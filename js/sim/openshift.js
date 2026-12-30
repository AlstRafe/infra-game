/* What OpenShift adds to a cluster: the SecurityContextConstraints (SCC), which decide what a pod may be and as whom it
 * runs; projects, which belong to somebody; the tokens of the users; and what tells how the cluster itself is
 * (ClusterVersion, ClusterOperator). */
(function (IG) {
  "use strict";
  const U = IG.util;
  const RBAC = "rbac.authorization.k8s.io";
  const VERSION = "5.0.6";
  const RELEASE = `quay.io/openshift-release-dev/ocp-release@sha256:${U.hex("ocp" + VERSION, 64)}`;

  /* ================================================================ the constraints */
  const COMMON = "configMap csi downwardAPI emptyDir ephemeral persistentVolumeClaim projected secret";
  const HOST_RISK = "WARNING: this SCC allows host access to namespaces, file systems, and PIDS.";
  const V2 =
    "it also requires to drop ALL capabilities and does not allow privilege escalation binaries. It will also default the seccomp profile to runtime/default if unset, otherwise this seccomp profile is required.";
  const NEW = {
    allowPrivilegeEscalation: false,
    allowedCapabilities: ["NET_BIND_SERVICE"],
    requiredDropCapabilities: ["ALL"],
    seccompProfiles: ["runtime/default"],
  };
  const NONROOT =
    "nonroot provides all features of the restricted SCC but allows users to run with any non-root UID.  The user must specify the UID or it must be specified on the by the manifest of the container runtime.";
  const NETWORK =
    "hostnetwork allows using host networking and host ports but still requires pods to be run with a UID and SELinux context that are allocated to the namespace.";
  const ADMINS = ["system:cluster-admins"];
  const RANGE = "MustRunAsRange";
  const ANY = "RunAsAny";
  const MUST = "MustRunAs";
  /** In the order in which they are tried: the one with a priority, then the strictest. name → [what it is for, the
   * strategies for user, SELinux, fsGroup and other groups, what else differs from "restricted"] */
  const SCCS = {
    "anyuid": [
      "anyuid provides all features of the restricted SCC but allows users to run with any UID and any GID.",
      [ANY, MUST, ANY, ANY],
      { groups: ADMINS, priority: 10, requiredDropCapabilities: ["MKNOD"] },
    ],
    "restricted-v2": [
      `restricted-v2 denies access to all host features and requires pods to be run with a UID, and SELinux context that are allocated to the namespace. This is the most restrictive SCC and it is used by default for authenticated users. On top of the legacy 'restricted' SCC, ${V2}`,
      [RANGE, MUST, MUST, ANY],
      NEW,
    ],
    "restricted": [
      "restricted denies access to all host features and requires pods to be run with a UID, and SELinux context that are allocated to the namespace.",
      [RANGE, MUST, MUST, ANY],
      { requiredDropCapabilities: ["KILL", "MKNOD", "SETUID", "SETGID"] },
    ],
    "nonroot-v2": [`${NONROOT} On top of the legacy 'nonroot' SCC, ${V2}`, ["MustRunAsNonRoot", MUST, ANY, ANY], NEW],
    "nonroot": [
      NONROOT,
      ["MustRunAsNonRoot", MUST, ANY, ANY],
      { requiredDropCapabilities: ["KILL", "MKNOD", "SETUID", "SETGID"] },
    ],
    "hostmount-anyuid": [
      "hostmount-anyuid provides all the features of the restricted SCC but allows host mounts and any UID by a pod.  This is primarily used by the persistent volume recycler. WARNING: this SCC allows host file system access as any UID, including UID 0.  Grant with caution.",
      [ANY, MUST, ANY, ANY],
      {
        allowHostDirVolumePlugin: true,
        requiredDropCapabilities: ["MKNOD"],
        users: ["system:serviceaccount:openshift-infra:pv-recycler-controller"],
        volumes: `${COMMON} hostPath nfs`,
      },
    ],
    "hostnetwork-v2": [
      `${NETWORK} On top of the legacy 'hostnetwork' SCC, ${V2}`,
      [RANGE, MUST, MUST, MUST],
      Object.assign({ allowHostNetwork: true, allowHostPorts: true }, NEW),
    ],
    "hostnetwork": [
      NETWORK,
      [RANGE, MUST, MUST, MUST],
      {
        allowHostNetwork: true,
        allowHostPorts: true,
        requiredDropCapabilities: ["KILL", "MKNOD", "SETUID", "SETGID"],
      },
    ],
    "hostaccess": [
      `hostaccess allows access to all host namespaces but still requires pods to be run with a UID and SELinux context that are allocated to the namespace. ${HOST_RISK}  It should only be used by trusted pods.  Grant with caution.`,
      [RANGE, MUST, MUST, ANY],
      {
        allowHostDirVolumePlugin: true,
        allowHostIPC: true,
        allowHostNetwork: true,
        allowHostPID: true,
        allowHostPorts: true,
        groups: ADMINS,
        requiredDropCapabilities: ["KILL", "MKNOD", "SETUID", "SETGID"],
        volumes: `${COMMON} hostPath`,
      },
    ],
    "node-exporter": [
      "node-exporter scc is used for the Prometheus node exporter",
      [ANY, ANY, ANY, ANY],
      {
        allowHostDirVolumePlugin: true,
        allowHostIPC: true,
        allowHostNetwork: true,
        allowHostPID: true,
        allowHostPorts: true,
        allowPrivilegedContainer: true,
        volumes: "*",
      },
    ],
    "privileged": [
      "privileged allows access to all privileged and host features and the ability to run as any user, any group, any fsGroup, and with any SELinux context.  WARNING: this is the most relaxed SCC and should be used only for cluster administration. Grant with caution.",
      [ANY, ANY, ANY, ANY],
      {
        allowHostDirVolumePlugin: true,
        allowHostIPC: true,
        allowHostNetwork: true,
        allowHostPID: true,
        allowHostPorts: true,
        allowPrivilegedContainer: true,
        allowedCapabilities: ["*"],
        allowedUnsafeSysctls: ["*"],
        groups: ADMINS.concat("system:nodes", "system:masters"),
        seccompProfiles: ["*"],
        users: ["system:admin", "system:serviceaccount:openshift-infra:build-controller"],
        volumes: "*",
      },
    ],
  };
  const ORDER = Object.keys(SCCS);
  function constraint(name) {
    const [description, [user, selinux, fsGroup, groups], more] = SCCS[name];
    return Object.assign(
      {
        allowHostDirVolumePlugin: false,
        allowHostIPC: false,
        allowHostNetwork: false,
        allowHostPID: false,
        allowHostPorts: false,
        allowPrivilegeEscalation: true,
        allowPrivilegedContainer: false,
        allowedCapabilities: null,
        apiVersion: "security.openshift.io/v1",
        defaultAddCapabilities: null,
        fsGroup: { type: fsGroup },
        groups: [],
        kind: "SecurityContextConstraints",
        metadata: {
          annotations: {
            "include.release.openshift.io/self-managed-high-availability": "true",
            "kubernetes.io/description": description,
            "release.openshift.io/create-only": "true",
          },
          name,
        },
        priority: null,
        readOnlyRootFilesystem: false,
        requiredDropCapabilities: null,
        runAsUser: { type: user },
        seLinuxContext: { type: selinux },
        supplementalGroups: { type: groups },
        users: [],
      },
      more,
      { volumes: (more.volumes || COMMON).split(" ").sort() },
    );
  }

  /* ---------------------------------------------------------------- what is given to a namespace */
  const STEP = 10000;
  /** The first of the 10000 user ids of a namespace. */
  const firstId = (ns) => 1000600000 + (U.hash("uid" + ns) % 9000) * STEP;
  /** Its level for SELinux: "s0:c26,c5". Every block of ids has five pairs of categories. */
  function levelOf(ns) {
    const n = ((firstId(ns) - 1000000000) / STEP) * 5;
    const high = Math.floor((1 + Math.sqrt(1 + 8 * n)) / 2);
    return `s0:c${high},c${n - (high * (high - 1)) / 2}`;
  }

  /** What a pod becomes under a constraint: {spec, wrong}, wrong: why it does not fit. */
  function shape(scc, ns, given) {
    const spec = U.clone(given);
    const wrong = [];
    const invalid = (path, value, why) => wrong.push(`${path}: Invalid value: ${JSON.stringify(value)}: ${why}`);
    const first = firstId(ns);
    const all = scc.volumes.includes("*");
    const pod = Object.assign({}, spec.securityContext);
    const set = (o, k, v) => {
      if (o[k] === undefined) o[k] = v;
    };
    if (scc.fsGroup.type === MUST) {
      set(pod, "fsGroup", first);
      if (pod.fsGroup !== first)
        invalid(".spec.securityContext.fsGroup", [pod.fsGroup], `${pod.fsGroup} is not an allowed group`);
    }
    if (scc.seLinuxContext.type === MUST) set(pod, "seLinuxOptions", { level: levelOf(ns) });
    if ((scc.seccompProfiles || [])[0] === "runtime/default") set(pod, "seccompProfile", { type: "RuntimeDefault" });
    for (const [k, may, what] of [
      ["hostNetwork", scc.allowHostNetwork, "Host network is"],
      ["hostPID", scc.allowHostPID, "Host PID is"],
      ["hostIPC", scc.allowHostIPC, "Host IPC is"],
    ])
      if (spec[k] && !may) invalid(`.spec.securityContext.${k}`, true, `${what} not allowed to be used`);
    (spec.volumes || []).forEach((v, i) => {
      const [type] = Object.keys(v).filter((k) => k !== "name");
      if (type && !all && !scc.volumes.includes(type))
        invalid(`spec.volumes[${i}]`, type, `${type} volumes are not allowed to be used`);
    });
    for (const part of ["initContainers", "containers"])
      (spec[part] || []).forEach((c, i) => {
        const at = `.${part}[${i}]`;
        const s = (c.securityContext = Object.assign({}, c.securityContext));
        const user = s.runAsUser ?? pod.runAsUser;
        if (scc.runAsUser.type === RANGE) {
          if (user === undefined) s.runAsUser = first;
          else if (user < first || user >= first + STEP)
            invalid(`${at}.runAsUser`, user, `must be in the ranges: [${first}, ${first + STEP - 1}]`);
          if (pod.runAsNonRoot === undefined) set(s, "runAsNonRoot", true);
        }
        if (scc.runAsUser.type === "MustRunAsNonRoot") {
          if (user === 0) invalid(`${at}.runAsUser`, 0, "running with the root UID is forbidden");
          if (pod.runAsNonRoot === undefined) set(s, "runAsNonRoot", true);
        }
        if (s.privileged && !scc.allowPrivilegedContainer)
          invalid(`${at}.privileged`, true, "Privileged containers are not allowed");
        const caps = Object.assign({}, s.capabilities);
        const allowed = scc.allowedCapabilities || [];
        for (const cap of caps.add || [])
          if (!allowed.includes("*") && !allowed.includes(cap))
            invalid(`${at}.capabilities.add`, cap, "capability may not be added");
        const must = (scc.requiredDropCapabilities || []).filter((k) => !(caps.drop || []).includes(k));
        if (must.length && !(caps.drop || []).includes("ALL")) {
          caps.drop = (caps.drop || []).concat(must);
          s.capabilities = caps;
        }
        for (const p of c.ports || [])
          if (p.hostPort && !scc.allowHostPorts)
            invalid(`${at}.containers[${i}].hostPort`, p.hostPort, "Host ports are not allowed to be used");
        if (scc.allowPrivilegeEscalation === false) {
          set(s, "allowPrivilegeEscalation", false);
          if (s.allowPrivilegeEscalation)
            invalid(
              `${at}.allowPrivilegeEscalation`,
              true,
              "Allowing privilege escalation for containers is not allowed",
            );
        }
        if (!Object.keys(s).length) delete c.securityContext;
      });
    if (Object.keys(pod).length) spec.securityContext = pod;
    return { spec, wrong };
  }

  /* ================================================================ the cluster */
  const OPERATORS =
    "authentication baremetal cloud-controller-manager cloud-credential cluster-autoscaler config-operator console control-plane-machine-set csi-snapshot-controller dns etcd image-registry ingress insights kube-apiserver kube-controller-manager kube-scheduler kube-storage-version-migrator machine-api machine-approver machine-config marketplace monitoring network node-tuning olm openshift-apiserver openshift-controller-manager openshift-samples operator-lifecycle-manager operator-lifecycle-manager-catalog operator-lifecycle-manager-packageserver service-ca storage";
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
  const OWN = ["route.openshift.io", "apps.openshift.io", "build.openshift.io", "image.openshift.io"];
  const READ = ["get", "list", "watch"];
  /** The roles that OpenShift brings besides those of Kubernetes: rules as [verbs, groups, resources, names]. */
  const ROLES = {
    "basic-user": [
      [["get"], ["user.openshift.io"], ["users"], ["~"]],
      [["list"], ["project.openshift.io"], ["projectrequests"]],
      [["get", "list"], [RBAC], ["clusterroles"]],
      [["get", "list"], ["storage.k8s.io"], ["storageclasses"]],
      [["list", "watch"], ["project.openshift.io"], ["projects"]],
    ],
    "cluster-reader": [
      [
        READ,
        [""],
        "configmaps endpoints events limitranges namespaces nodes persistentvolumeclaims persistentvolumes pods pods/log replicationcontrollers resourcequotas serviceaccounts services".split(
          " ",
        ),
      ],
      [READ, ["metrics.k8s.io", "config.openshift.io", "security.openshift.io", "project.openshift.io"], ["*"]],
      [
        READ,
        "apps autoscaling batch networking.k8s.io policy scheduling.k8s.io storage.k8s.io".split(" ").concat(RBAC, OWN),
        ["*"],
      ],
    ],
    "self-provisioner": [[["create"], ["project.openshift.io"], ["projectrequests"]]],
    "system:deployer": [[["get", "list"], [""], ["replicationcontrollers"]]],
    "system:image-builder": [[["get", "update"], ["image.openshift.io"], ["imagestreams/layers"]]],
    "system:image-puller": [[["get"], ["image.openshift.io"], ["imagestreams/layers"]]],
  };
  /** Who has them: ClusterRoleBinding → [role, groups]. */
  const BOUND = {
    "basic-users": ["basic-user", "system:authenticated"],
    "cluster-admins": ["cluster-admin", "system:cluster-admins"],
    "cluster-readers": ["cluster-reader", "system:cluster-readers"],
    "self-provisioners": ["self-provisioner", "system:authenticated:oauth"],
    "system:openshift:scc:restricted-v2": ["system:openshift:scc:restricted-v2", "system:authenticated"],
  };
  const group = (name) => ({ apiGroup: RBAC, kind: "Group", name });
  const roleRef = (name) => ({ apiGroup: RBAC, kind: "ClusterRole", name });

  /** The part of a cluster (sim/k8s.js) that only OpenShift has. */
  IG.OpenShift = class extends /** @type {any} */ (IG.Policy) {
    /* ------------------------------------------------------------ users and projects */
    /** The token of a user (oc whoami -t). */
    tokenOf(user) {
      const text = U.b64(U.hex(`${this.name}/${user}`, 40)).replace(/[+/=]/g, "x");
      return `sha256~${text.slice(0, 43)}`;
    }
    /** The projects that somebody may see. */
    projectsFor(who) {
      return this.list("Namespace")
        .map((o) => o.metadata.name)
        .filter((ns) => this.may(who, { verb: "get", group: "", resource: "namespaces", name: ns, ns }))
        .sort();
    }
    /** Makes somebody the owner of a project. */
    giveProject(ns, user) {
      const subject = { apiGroup: RBAC, kind: "User", name: user };
      const old = this.get("RoleBinding", ns, "admin");
      if (old && old.subjects.some((s) => s.name === user)) return;
      this.store({
        apiVersion: `${RBAC}/v1`,
        kind: "RoleBinding",
        metadata: { name: "admin", namespace: ns },
        roleRef: roleRef("admin"),
        subjects: (old ? old.subjects : []).concat(subject),
      });
    }
    /** What OpenShift writes into every new namespace. */
    marksOf(ns) {
      const range = `${firstId(ns)}/${STEP}`;
      return {
        annotations: {
          "openshift.io/sa.scc.mcs": levelOf(ns),
          "openshift.io/sa.scc.supplemental-groups": range,
          "openshift.io/sa.scc.uid-range": range,
        },
        labels: {
          "pod-security.kubernetes.io/audit": "restricted",
          "pod-security.kubernetes.io/audit-version": "latest",
          "pod-security.kubernetes.io/warn": "restricted",
          "pod-security.kubernetes.io/warn-version": "latest",
        },
      };
    }
    /** The bindings of every project: its accounts may build, push and pull images. */
    bindAccounts(ns, at) {
      const account = (name) => ({ kind: "ServiceAccount", name, namespace: ns });
      for (const [name, role, subject, what] of [
        [
          "system:deployers",
          "system:deployer",
          account("deployer"),
          "deploymentconfigs in this namespace to rollout pods in",
        ],
        [
          "system:image-builders",
          "system:image-builder",
          account("builder"),
          "builds in this namespace to push images to",
        ],
        [
          "system:image-pullers",
          "system:image-puller",
          group(`system:serviceaccounts:${ns}`),
          "all pods in this namespace to pull images from",
        ],
      ])
        if (!this.get("RoleBinding", ns, name))
          this.store(
            {
              apiVersion: `${RBAC}/v1`,
              kind: "RoleBinding",
              metadata: {
                name,
                namespace: ns,
                annotations: {
                  "openshift.io/description": `Allows ${what} this namespace.  It is auto-managed by a controller; remove subjects to disable.`,
                },
              },
              roleRef: roleRef(role),
              subjects: [subject],
            },
            at,
          );
    }
    seedRoles() {
      if (this.seeded) return;
      super.seedRoles();
      if (!this.openshift) return;
      const boot = { labels: { "kubernetes.io/bootstrapping": "rbac-defaults" } };
      const make = (kind, name, more) => {
        if (!this.get(kind, null, name))
          this.store(
            Object.assign({ apiVersion: `${RBAC}/v1`, kind, metadata: Object.assign({ name }, U.clone(boot)) }, more),
            this.created,
          );
      };
      for (const [name, rules] of Object.entries(ROLES))
        make("ClusterRole", name, {
          rules: rules.map(([verbs, apiGroups, resources, resourceNames]) =>
            Object.assign({ verbs, apiGroups, resources }, resourceNames ? { resourceNames } : {}),
          ),
        });
      for (const name of ORDER)
        make("ClusterRole", `system:openshift:scc:${name}`, {
          rules: [
            {
              verbs: ["use"],
              apiGroups: ["security.openshift.io"],
              resources: ["securitycontextconstraints"],
              resourceNames: [name],
            },
          ],
        });
      for (const [name, [role, to]] of Object.entries(BOUND))
        make("ClusterRoleBinding", name, { roleRef: roleRef(role), subjects: [group(to)] });
    }
    /** admin and edit may do everything with routes, builds and images, view may look at them. */
    rulesOf(role) {
      const rules = super.rulesOf(role);
      const { name } = role ? role.metadata : { name: "" };
      if (!this.openshift || !role || role.kind !== "ClusterRole" || !/^(admin|edit|view)$/.test(name)) return rules;
      const project = { apiGroups: ["project.openshift.io"], resources: ["projects"] };
      return rules.concat(
        { verbs: name === "view" ? READ : ["*"], apiGroups: OWN, resources: ["*"] },
        Object.assign({ verbs: name === "admin" ? ["get", "delete", "patch", "update"] : ["get"] }, project),
      );
    }

    /* ------------------------------------------------------------ what a pod may be */
    /** The constraints in the order in which they are tried. */
    constraints() {
      const place = (name) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);
      return this.list("SecurityContextConstraints").sort(
        (a, b) => (b.priority || 0) - (a.priority || 0) || place(a.metadata.name) - place(b.metadata.name),
      );
    }
    mayUse(who, scc, ns) {
      const { name } = scc.metadata;
      return (
        (scc.users || []).includes(who.name) ||
        (scc.groups || []).some((g) => who.groups.includes(g)) ||
        this.may(who, {
          verb: "use",
          group: "security.openshift.io",
          resource: "securitycontextconstraints",
          name,
          ns,
        })
      );
    }
    /** Finds the constraint for a new pod: {name, spec} with what it fills in, or {why} when none lets it in.
     * who: somebody who makes the pod himself; otherwise only its account counts. */
    constrain(ns, spec, who) {
      const account = this.whoIs("", `system:serviceaccount:${ns}:${spec.serviceAccountName || "default"}`);
      const tried = [];
      for (const scc of this.constraints()) {
        const { name } = scc.metadata;
        if (![who, account].some((w) => w && this.mayUse(w, scc, ns))) {
          tried.push(`provider "${name}": Forbidden: not usable by user or serviceaccount`);
          continue;
        }
        const { spec: made, wrong } = shape(scc, ns, spec);
        if (!wrong.length) return { name, spec: made };
        tried.push(...wrong.map((w) => `provider ${name}: ${w}`));
      }
      return { why: `unable to validate against any security context constraint: [${tried.join(", ")}]` };
    }
    /** May the containers of a pod run as the user of their image, root too? */
    freeUser(pod) {
      if (!this.openshift) return true;
      const scc = this.get("SecurityContextConstraints", null, (pod.annotations || {})["openshift.io/scc"]);
      return !scc || scc.runAsUser.type === ANY;
    }
    /** The accounts ("namespace/name") that somebody has given a constraint under which root may run. */
    get anyuid() {
      const out = new Set();
      for (const b of this.list("ClusterRoleBinding").concat(this.list("RoleBinding"))) {
        const [, name] = /^system:openshift:scc:(.+)$/.exec(b.roleRef.name) || [];
        const scc = name && this.get("SecurityContextConstraints", null, name);
        if (!scc || scc.runAsUser.type !== ANY) continue;
        for (const s of b.subjects || [])
          if (s.kind === "ServiceAccount") out.add(`${s.namespace || b.metadata.namespace}/${s.name}`);
      }
      return out;
    }

    /* ------------------------------------------------------------ how the cluster is */
    /** What the installer leaves behind besides the workloads. */
    foundOpenShift() {
      const at = this.created + 38 * 60e3;
      const since = iso(at);
      for (const name of ORDER) this.store(constraint(name), this.created);
      const cond = (type, status, reason, message) =>
        Object.assign({ lastTransitionTime: since }, message ? { message } : {}, reason ? { reason } : {}, {
          status,
          type,
        });
      this.store(
        {
          apiVersion: "config.openshift.io/v1",
          kind: "ClusterVersion",
          metadata: { name: "version" },
          spec: { channel: "stable-5.0", clusterID: this.uidOf("Cluster", "", this.name) },
          status: {
            availableUpdates: null,
            conditions: [
              cond("RetrievedUpdates", "True"),
              cond("Available", "True", "", `Done applying ${VERSION}`),
              cond("Failing", "False"),
              cond("Progressing", "False", "", `Cluster version is ${VERSION}`),
            ],
            desired: { channels: ["candidate-5.0", "fast-5.0", "stable-5.0"], image: RELEASE, version: VERSION },
            history: [
              {
                completionTime: since,
                image: RELEASE,
                startedTime: iso(this.created),
                state: "Completed",
                verified: false,
                version: VERSION,
              },
            ],
            observedGeneration: 1,
          },
        },
        this.created,
      );
      for (const name of OPERATORS.split(" "))
        this.store(
          {
            apiVersion: "config.openshift.io/v1",
            kind: "ClusterOperator",
            metadata: { name },
            spec: {},
            status: {
              conditions: [
                cond("Degraded", "False", "AsExpected", "All is well"),
                cond("Progressing", "False", "AsExpected", "All is well"),
                cond("Available", "True", "AsExpected", "All is well"),
                cond("Upgradeable", "True", "AsExpected", "All is well"),
              ],
              extension: null,
              versions: [{ name: "operator", version: VERSION }],
            },
          },
          this.created,
        );
    }
  };

  IG.openshift = { VERSION, firstId, levelOf };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
