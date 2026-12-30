/* oc: the client of OpenShift. What it shares with kubectl is in kubectl.js, kubechange.js and podcmd.js; here is what
 * only oc has: login, projects, new-app, status, routes, extract, policy. The words are those of oc 5.0. */
(function (IG) {
  "use strict";
  const { VFS } = IG;
  const U = IG.util;
  const { KINDS, nameProblem, selects } = IG.kinds;
  const P = IG.kubePrint;
  const { PrintError } = P;
  const { ApiError, refusal } = IG.k8s;
  const { duration } = IG.docker;
  const { COMMANDS, TOPS, ALIAS, NEEDS, ABSENT, allow, create, done, dryOf, nick, no, objects, quoted, usage } =
    IG.kubectl;
  const FLAGS = IG.kubeFlags;
  const VERSION = "5.0.6";

  TOPS.oc =
    "adm annotate api-resources api-versions apply attach auth autoscale cancel-build cluster-info completion config cp create debug delete describe diff edit events exec explain expose extract get get-token help idle image import-image kuberc kustomize label login logout logs new-app new-build new-project observe options patch plugin policy port-forward process project projects proxy registry replace rollback rollout rsh rsync run scale secrets set start-build status tag version wait whoami".split(
      " ",
    );
  /** What oc has and this simulator has not: a word in here is no slip of the pen. */
  Object.assign(ABSENT, {
    "oc": "cancel-build get-token idle image import-image new-build observe process registry rollback rsync secrets start-build tag",
    "oc adm":
      "build-chain catalog copy-to-node create-bootstrap-project-template create-error-template create-login-template create-provider-selection-template groups inspect migrate must-gather node-image node-logs ocp-certificates prune reboot-machine-config-pool release restart-kubelet upgrade verify-image-signature wait-for-node-reboot wait-for-stable-cluster",
    "oc create":
      "build clusterresourcequota deploymentconfig dc identity imagestream is imagestreamtag istag user useridentitymapping",
    "oc rollout": "cancel latest retry",
    "oc set":
      "build-hook build-secret data deployment-hook image-lookup probe route-backends triggers volume volumes volumemounts",
  });
  // what kubectl has at the top is under `oc adm`
  for (const path of Object.keys(FLAGS))
    if (/^(certificate|cordon|drain|taint|top|uncordon)( |$)/.test(path)) {
      FLAGS[`oc adm ${path}`] = FLAGS[path];
      if (COMMANDS[path]) COMMANDS[`oc adm ${path}`] = COMMANDS[path];
    }
  for (const [path, name] of Object.entries(ALIAS)) if (path.startsWith("top ")) ALIAS[`adm ${path}`] = name;

  /* ================================================================ who is logged in, and where */
  const adminOf = (cl, user) => !!(cl.users[user] || {}).admin;
  /** The projects that a user sees. */
  const projectsOf = (cl, user) => cl.projectsFor(cl.whoIs(user));
  /** Goes to a project: the kubeconfig gets a context of its own for it. */
  function enter(x, cl, user, ns) {
    x.w.addContext(`${ns}/${nick(cl)}/${user}`, cl.name, ns, user);
  }
  /** The connection of a command that only OpenShift can answer. what: what the API server is asked for. */
  function openshift(x, what) {
    const cl = x.connect();
    if (!cl.openshift) throw refusal("NotFound", `the server could not find the requested resource (${what})`);
    return cl;
  }

  /* ================================================================ login, logout, whoami */
  const VERIFY = " - verify you have provided the correct host and port and that the server is currently running.";
  /** The cluster that a URL means; stops when nobody answers there. */
  function clusterAt(x, url) {
    const { w } = x;
    const [, , host, port = ""] = /^(https?:\/\/)?([^:/]+)(?::([^/]*))?/.exec(url) || no(`Not a valid URL: ${url}.`);
    if (port && !/^\d+$/.test(port))
      no(`not a valid port: strconv.ParseUint: parsing ${quoted(url.split(":").pop())}: invalid syntax`);
    const all = Object.values(w.clusters);
    const near = all.find((c) => c.apiHost() === host);
    const at = port || "443";
    const cl = all.find((c) => c.server.replace(/^https?:\/\//, "") === `${host}:${at}`);
    if (cl) return cl;
    if (near)
      no(
        `dial tcp ${near.externalDns(host) || "10.0.0.10"}:${at}: connect: connection refused${VERIFY}\nℹ ${IG.t("API のポートまで書きます: {0}", { 0: near.server })}`,
      );
    if (/^(localhost|127\.)/.test(host)) no(`dial tcp 127.0.0.1:${at}: connect: connection refused${VERIFY}`);
    return no(`dial tcp: lookup ${host} on 127.0.0.53:53: no such host${VERIFY}`);
  }
  /** After a login: which projects there are, and which one is used. */
  function landed(x, cl, user) {
    const projects = projectsOf(cl, user);
    const before = x.w.context();
    const was = before && before.cluster === cl.name ? before.namespace : "";
    let ns = "default";
    if (!projects.length)
      x.say(
        "You don't have any projects. You can try to create a new project, by running\n\n    oc new-project <projectname>\n\n",
      );
    else if (projects.length === 1) {
      [ns] = projects;
      x.say(`You have one project on this server: "${ns}"\n\nUsing project "${ns}".\n`);
    } else {
      ns = projects.includes(was) ? was : projects.includes("default") ? "default" : projects[0];
      x.say(
        projects.length > 50
          ? `You have access to ${projects.length} projects, the list has been suppressed. You can list all projects with 'oc projects'\n\n`
          : `You have access to the following projects and can switch between them with 'oc project <projectname>':\n\n${projects.map((p) => `${p === ns ? "  * " : "    "}${p}\n`).join("")}\n`,
      );
      x.say(`Using project "${ns}".\n`);
    }
    for (const c of Object.values(x.w.kube.contexts)) if (c.cluster === cl.name && c.user === user) delete c.out;
    enter(x, cl, user, ns);
    x.w.emit(`oc login: ${user}@${cl.name}`);
    return 0;
  }
  COMMANDS["oc login"] = (x) => {
    const { f, pos, ctx, sh, w } = x;
    if (pos.length > 1) no("Only the server URL may be specified as an argument");
    const now = w.context();
    const url = pos[0] || f.server || (now && w.clusters[now.cluster] ? w.clusters[now.cluster].server : "");
    if (!url) no("A server URL must be specified");
    const first = !Object.keys(w.kube.contexts).length;
    const cl = clusterAt(x, url);
    if (f["insecure-skip-tls-verify"])
      x.err("WARNING: Using insecure TLS client config. Setting this option is not supported!\n\n");
    if (f.token) {
      const [user] = Object.keys(cl.openshift ? cl.users : {}).filter((u) => cl.tokenOf(u) === f.token);
      if (!user) no("The token provided is invalid or expired.\n");
      x.say(`Logged into "${cl.server}" as "${user}" using the token provided.\n\n`);
      return landed(x, cl, user);
    }
    if (!cl.openshift)
      no(
        `couldn't get ${cl.server}/.well-known/oauth-authorization-server: unexpected response status 401\nℹ ${IG.t("OpenShift ではないクラスタです。kubectl を使ってください。")}`,
      );
    let user = f.username;
    const known = Object.values(w.kube.contexts).find(
      (c) => c.cluster === cl.name && !c.out && (!user || c.user === user),
    );
    if (known && !f.password) {
      x.say(`Logged into "${cl.server}" as "${known.user}" using existing credentials.\n\n`);
      return landed(x, cl, known.user);
    }
    const go = (password) => {
      const u = cl.users[user];
      if (!u || u.password !== password) {
        x.say("Login failed (401 Unauthorized)\nVerify you have provided the correct credentials.\n");
        return 1;
      }
      x.say("Login successful.\n\n");
      landed(x, cl, user);
      if (first) x.say("Welcome! See 'oc help' to get started.\n");
      return 0;
    };
    if (user && f.password !== undefined) return go(f.password);
    x.say(`Authentication required for ${cl.server} (openshift)\n`);
    if (!ctx.io.stdin.tty) {
      const [name, password = ""] = (user ? [user] : []).concat((ctx.stdin || "").split("\n"));
      x.say(user ? `Username: ${user}\nPassword: \n` : "Username: Password: \n");
      user = name;
      return go(password);
    }
    if (user) x.say(`Username: ${user}\n`);
    const repl = {
      name: "oc login",
      secret: true,
      hidden: !!user,
      stop: () => ({ done: true, code: 1 }),
      prompt: () => (user ? "Password: " : "Username: "),
      line(raw) {
        if (!user) {
          user = raw.trim();
          repl.hidden = !!user;
          return { out: "" };
        }
        return Object.assign(
          IG.dockerCli.collect(x, () => go(raw)),
          { done: true },
        );
      },
    };
    sh.repl = repl;
    return 0;
  };
  COMMANDS["oc logout"] = (x) => {
    const cl = x.connect();
    const { user, out } = x.context;
    if (!cl.openshift || out) no("You must have a token in order to logout.");
    // the contexts stay, but without a token
    for (const c of Object.values(x.w.kube.contexts)) if (c.cluster === cl.name && c.user === user) c.out = true;
    return x.say(`Logged "${user}" out on "${cl.server}"\n`);
  };
  COMMANDS["oc whoami"] = (x) => {
    const { f } = x;
    const cl = x.connect();
    if (f["show-context"]) return x.say(x.w.kube.current + "\n");
    if (f["show-server"]) return x.say(cl.server + "\n");
    if (f["show-console"]) {
      openshift(x, "get configmaps console-public");
      return x.say(`https://console-openshift-console.${cl.appsDomain}\n`);
    }
    if (f["show-token"]) {
      if (!cl.openshift || x.context.out) no("no token is currently in use for this session");
      return x.say(cl.tokenOf(x.user) + "\n");
    }
    if (x.context.out)
      throw refusal(
        "Forbidden",
        `users.user.openshift.io "~" is forbidden: User "${x.who.name}" cannot get resource "users" in API group "user.openshift.io" at the cluster scope`,
      );
    return x.say(x.who.name + "\n");
  };
  COMMANDS["oc version"] = (x) => {
    const { f } = x;
    if (f.output !== undefined && !/^(json|yaml)$/.test(f.output)) no("--output must be 'yaml' or 'json'");
    /** @type {any} */
    const out = {
      clientVersion: {
        major: "0",
        minor: "",
        gitVersion: "5.0.0-202612141734.p2.g3e165b4.assembly.stream.el9-3e165b4",
        gitCommit: "3e165b43986c425ff6261bfee33ab366e635053b",
        gitTreeState: "clean",
        buildDate: "2026-12-15T00:04:08Z",
        goVersion: "go1.26.10 (Red Hat 1.26.10-1.el9_8) X:strictfipsruntime",
        compiler: "gc",
        platform: "linux/amd64",
      },
      kustomizeVersion: "v5.8.1",
    };
    try {
      const cl = f.client ? null : x.connect(0);
      if (cl) {
        out.serverVersion = cl.versionInfo();
        // who may not look at the ClusterVersion does not see the version of OpenShift
        if (cl.openshift && adminOf(cl, x.user)) out.openshiftVersion = VERSION;
      }
    } catch (e) {
      if (!(e instanceof PrintError)) throw e;
    }
    out.releaseClientVersion = VERSION;
    if (f.output === "json") return x.say(JSON.stringify(out, null, 2) + "\n");
    if (f.output === "yaml") return x.say(P.yaml(out) + "\n");
    x.say(`Client Version: ${VERSION}\nKustomize Version: ${out.kustomizeVersion}\n`);
    if (out.openshiftVersion) x.say(`Server Version: ${out.openshiftVersion}\n`);
    if (out.serverVersion) x.say(`Kubernetes Version: ${out.serverVersion.gitVersion}\n`);
    return 0;
  };

  /* ================================================================ projects */
  const NOBODY =
    "You are not a member of any projects. You can request a project to be created with the 'new-project' command.";
  /** 'Using project "web" on server "https://…".', with the name of the context where that is another one. */
  function usingProject(x, cl) {
    const { current } = x.w.kube;
    const { namespace } = x.context;
    const usual = current === `${namespace}/${nick(cl)}/${x.user}`;
    return `Using project "${namespace}"${usual ? "" : ` from context named "${current}"`} on server "${cl.server}".\n`;
  }
  COMMANDS["oc project"] = (x) => {
    const { f, pos } = x;
    if (pos.length > 1) no("Only one argument is supported (project name or context name).");
    const cl = x.connect();
    const [name] = pos;
    const { contexts, current } = x.w.kube;
    if (!name) return x.say(f.short ? x.context.namespace + "\n" : usingProject(x, cl));
    // the name of a context does as well
    if (Object.prototype.hasOwnProperty.call(contexts, name)) {
      x.w.kube.current = name;
      const { cluster, namespace } = contexts[name];
      return x.say(
        `Now using project "${namespace}" from context named "${name}" on server "${(x.w.clusters[cluster] || cl).server}".\n`,
      );
    }
    const mine = projectsOf(cl, x.user);
    const admin = !cl.openshift || adminOf(cl, x.user);
    if (!mine.includes(name)) {
      const list = !mine.length
        ? NOBODY
        : mine.length === 1
          ? `You have one project on this server: ${mine[0]}`
          : `Your projects are:\n${mine.map((p) => `* ${p}`).join("\n")}`;
      no(
        `${admin ? `A project named "${name}" does not exist on "${cl.server}".` : `You are not a member of project "${name}".`}\n${list}`,
      );
    }
    const same = x.context.namespace === name;
    if (!same || current !== `${name}/${nick(cl)}/${x.user}`) enter(x, cl, x.user, name);
    if (f.short) return x.say(name + "\n");
    return x.say(`${same ? "Already on" : "Now using"} project "${name}" on server "${cl.server}".\n`);
  };
  COMMANDS["oc projects"] = (x) => {
    const cl = x.connect();
    const mine = projectsOf(cl, x.user);
    if (x.f.short) return x.say(mine.map((p) => p + "\n").join(""));
    if (!mine.length) return x.say(NOBODY + "\n");
    x.say(
      mine.length === 1
        ? `You have one project on this server: "${mine[0]}".\n`
        : `You have access to the following projects and can switch between them with ' project <projectname>':\n\n${mine.map((p) => `${p === x.context.namespace ? "  * " : "    "}${p}\n`).join("")}`,
    );
    return x.say("\n" + usingProject(x, cl));
  };
  COMMANDS["oc new-project"] = (x) => {
    const { f, pos } = x;
    if (pos.length !== 1) no("must have exactly one argument");
    const [name] = pos;
    const cl = openshift(x, "get projectrequests.project.openshift.io");
    if (!cl.may(x.who, { verb: "create", group: "project.openshift.io", resource: "projectrequests" }))
      throw refusal("Forbidden", "You may not request a new project via this API.");
    const why = nameProblem("Namespace", name);
    if (why) {
      const text = `metadata.name: Invalid value: ${quoted(name)}: ${why}`;
      throw new ApiError(`The ProjectRequest "${name}" is invalid: ${text}`, "Invalid", text);
    }
    if (cl.get("Namespace", null, name))
      throw new ApiError(
        `Error from server (AlreadyExists): project.project.openshift.io "${name}" already exists`,
        "AlreadyExists",
      );
    cl.send(
      {
        apiVersion: "v1",
        kind: "Namespace",
        metadata: {
          name,
          annotations: {
            "openshift.io/description": f.description || "",
            "openshift.io/display-name": f["display-name"] || "",
            "openshift.io/requester": x.who.name,
          },
        },
      },
      null,
      { create: true, owner: x.who.name },
    );
    if (f["skip-config-write"])
      return x.say(
        `Project "${name}" created on server "${cl.server}".\n\nTo switch to this project and start adding applications, use:\n\n    oc project ${name}\n`,
      );
    enter(x, cl, x.user, name);
    return x.say(
      `Now using project "${name}" on server "${cl.server}".\n\nYou can add applications to this project with the 'new-app' command. For example, try:\n\n    oc new-app rails-postgresql-example\n\nto build a new example application in Ruby. Or use kubectl to deploy a simple Kubernetes application:\n\n    kubectl create deployment hello-node --image=registry.k8s.io/e2e-test-images/agnhost:2.43 -- /agnhost serve-hostname\n\n`,
    );
  };
  COMMANDS["oc adm new-project"] = (x) => {
    if (x.pos.length !== 1) no("must have exactly one argument");
    const cl = openshift(x, "post projects.project.openshift.io");
    const [name] = x.pos;
    allow(x, "create", KINDS.Project, null);
    cl.send({ apiVersion: "v1", kind: "Namespace", metadata: { name } }, null, { create: true });
    return x.say(`Created project ${name}\n`);
  };

  /* ================================================================ describe */
  /** What oc writes about its own kinds: one cell and the next with a tab between, as Go's tabwriter sets them. */
  const page = (rows) => P.tabs(rows.map((r) => r.join("\t")).join("\n"), 0, 1, 8) + "\n";
  const shown = (v) => (v === undefined || v === null || v === "" ? "<none>" : String(v));
  const joined = (list) => shown((list || []).join(","));
  /** A map, a line for each key. */
  const pairs = (title, map) => {
    const lines = Object.keys(map || {})
      .sort()
      .flatMap((k) => `${k}=${map[k]}`.split("\n"));
    return lines.length ? lines.map((l, i) => [i ? "" : title, l]) : [[title, "<none>"]];
  };
  const head = (o, x) => [
    ["Name:", o.metadata.name],
    ...(o.metadata.namespace ? [["Namespace:", o.metadata.namespace]] : []),
    ["Created:", `${duration(x.now() - Date.parse(o.metadata.creationTimestamp))} ago`],
    ...pairs("Labels:", o.metadata.labels),
    ...pairs("Annotations:", o.metadata.annotations),
  ];
  IG.ocDescribe = {
    Route(o, x) {
      const { spec, status = {} } = o;
      const ago = (at) => `${duration(x.now() - Date.parse(at)).toLowerCase()} ago`;
      const rows = head(o, x);
      rows.push(["Requested Host:", spec.host || "<auto>"]);
      for (const i of status.ingress || []) {
        const c = (i.conditions || []).find((k) => k.type === "Admitted");
        if (!c) continue;
        const by = `router ${i.routerName}`;
        const host = `(host ${i.routerCanonicalHostname})`;
        if (c.status === "True") rows.push(["", `   exposed on ${by} ${host} ${ago(c.lastTransitionTime)}`]);
        else {
          rows.push(["", `rejected by ${by}:  ${host}${c.reason} (${ago(c.lastTransitionTime)})`]);
          if (c.message) rows.push(["", `  ${c.message}`]);
        }
      }
      const { termination, insecureEdgeTerminationPolicy: open } = spec.tls || {};
      const port = spec.port && spec.port.targetPort;
      rows.push(
        ["Path:", shown(spec.path)],
        ["TLS Termination:", shown(termination)],
        ["Insecure Policy:", shown(open)],
        ["Endpoint Port:", port === undefined ? "<all endpoint ports>" : port],
      );
      const { namespace: ns } = o.metadata;
      const all = [spec.to].concat(spec.alternateBackends || []);
      const sum = all.reduce((n, b) => n + (b.weight ?? 0), 0);
      for (const b of all) {
        const e = x.cl.every("Endpoints", ns).find((i) => i.metadata.name === b.name);
        const at = ((e && e.subsets) || []).flatMap((s) =>
          (s.ports || [])
            .filter((p) => port === undefined || p.name === String(port) || p.port === Number(port))
            .flatMap((p) => (s.addresses || []).map((a) => `${a.ip}:${p.port}`)),
        );
        rows.push(
          [""],
          ["Service:", b.name],
          ["Weight:", sum ? `${b.weight ?? 0} (${Math.floor((100 * (b.weight ?? 0)) / sum)}%)` : "0"],
          ["Endpoints:", e ? shown(at.join(", ")) : `<error: endpoints "${b.name}" not found>`],
        );
      }
      return page(rows);
    },
    Project(o, x) {
      const { name, annotations: notes = {} } = o.metadata;
      const rows = head(o, x);
      rows.push(
        ["Display Name:", shown(notes["openshift.io/display-name"])],
        ["Description:", shown(notes["openshift.io/description"])],
        ["Status:", o.status.phase],
        ["Node Selector:", shown(notes["openshift.io/node-selector"])],
      );
      const quotas = x.cl.every("ResourceQuota", name);
      rows.push(quotas.length ? ["Quota:"] : ["Quota:", "<none>"]);
      for (const q of quotas) {
        rows.push(["", "Name:", q.metadata.name], ["", "Resource", "Used", "Hard"], ["", "--------", "----", "----"]);
        for (const k of Object.keys(q.status.hard || {}).sort())
          rows.push(["", k, (q.status.used || {})[k] || "0", q.status.hard[k]]);
      }
      const ranges = x.cl.every("LimitRange", name);
      rows.push(ranges.length ? ["Resource limits:"] : ["Resource limits:", "<none>"]);
      const COLS = ["Type", "Resource", "Min", "Max", "Default Request", "Default Limit", "Max Limit/Request Ratio"];
      for (const l of ranges) {
        rows.push(["", "Name:", l.metadata.name], ["", ...COLS], ["", ...COLS.map((c) => "-".repeat(c.length))]);
        for (const i of l.spec.limits) {
          const sides = [i.min, i.max, i.defaultRequest, i.default, i.maxLimitRequestRatio];
          for (const k of [...new Set(sides.flatMap((s) => Object.keys(s || {})))].sort())
            rows.push(["", i.type, k, ...sides.map((s) => (s || {})[k] || "-")]);
        }
      }
      return page(rows);
    },
    SecurityContextConstraints(o) {
      const range = (v) => ((v || {}).ranges || []).map((r) => `${r.min}-${r.max}`).join(",");
      const user = o.runAsUser || {};
      const se = (o.seLinuxContext || {}).seLinuxOptions || {};
      return page([
        ["Name:", o.metadata.name],
        ["Priority:", shown(o.priority)],
        ["Access:", ""],
        ["  Users:", joined(o.users)],
        ["  Groups:", joined(o.groups)],
        ["Settings:", ""],
        ["  Allow Privileged:", !!o.allowPrivilegedContainer],
        ["  Allow Privilege Escalation:", o.allowPrivilegeEscalation !== false],
        ["  Default Add Capabilities:", joined(o.defaultAddCapabilities)],
        ["  Required Drop Capabilities:", joined(o.requiredDropCapabilities)],
        ["  Allowed Capabilities:", joined(o.allowedCapabilities)],
        ["  Allowed Seccomp Profiles:", joined(o.seccompProfiles)],
        ["  Allowed Volume Types:", joined(o.volumes)],
        ["  Allowed Flexvolumes:", "<all>"],
        ["  Allowed Unsafe Sysctls:", joined(o.allowedUnsafeSysctls)],
        ["  Forbidden Sysctls:", joined(o.forbiddenSysctls)],
        ["  Allow Host Network:", !!o.allowHostNetwork],
        ["  Allow Host Ports:", !!o.allowHostPorts],
        ["  Allow Host PID:", !!o.allowHostPID],
        ["  Allow Host IPC:", !!o.allowHostIPC],
        ["  Read Only Root Filesystem:", !!o.readOnlyRootFilesystem],
        [`  Run As User Strategy: ${user.type}`, ""],
        ["    UID:", shown(user.uid)],
        ["    UID Range Min:", shown(user.uidRangeMin)],
        ["    UID Range Max:", shown(user.uidRangeMax)],
        [`  SELinux Context Strategy: ${(o.seLinuxContext || {}).type}`, ""],
        ["    User:", shown(se.user)],
        ["    Role:", shown(se.role)],
        ["    Type:", shown(se.type)],
        ["    Level:", shown(se.level)],
        [`  FSGroup Strategy: ${(o.fsGroup || {}).type}`, ""],
        ["    Ranges:", shown(range(o.fsGroup))],
        [`  Supplemental Groups Strategy: ${(o.supplementalGroups || {}).type}`, ""],
        ["    Ranges:", shown(range(o.supplementalGroups))],
      ]);
    },
  };

  /* ================================================================ new-app */
  const TYPES = `The 'oc new-app' command will match arguments to the following types:

  1. Images tagged into image streams in the current project or the 'openshift' project
     - if you don't specify a tag, we'll add ':latest'
  2. Images in the container storage, on remote registries, or on the local container engine
  3. Templates in the current project or the 'openshift' project
  4. Git repository URLs or local paths that point to Git repositories

--allow-missing-images can be used to point to an image that does not exist yet.

See 'oc new-app -h' for examples.`;
  COMMANDS["oc new-app"] = (x) => {
    const { f, pos, w } = x;
    const words = pos.filter((p) => !/^\w+=/.test(p));
    const [image] = (f.image || f["docker-image"] || []).concat(words);
    if (!image)
      usage(
        x,
        "You must specify one or more images, image streams, templates, or source code locations to create an application.\n\nTo list all local templates and image streams, use:\n\n  oc new-app -L\n\nTo search templates, image streams, and container images that match the arguments provided, use:\n\n  oc new-app -S php\n  oc new-app -S --template=rails\n  oc new-app -S --image-stream=mysql\n  oc new-app -S --image=registry.access.redhat.com/ubi8/python-38\n\nFor details on how to use the results from those searches to provide images, image streams, templates, or source code locations as inputs into 'oc new-app', use:\n\n  oc help new-app\n",
      );
    const cl = openshift(x, "post imagestreamimports.image.openshift.io");
    if (/^(https?:\/\/|git@).*\.git$|^(https?:\/\/)?git(hub|lab)\.com\//.test(image))
      no(IG.t("ℹ ソースコードからのビルド（S2I）はこのシミュレータにはありません。イメージの名前を指定してください。"));
    const pull = w.pullImage(image, cl.pullAuths(x.ns, {}));
    if (!pull.ok)
      no(
        `unable to locate any images in image streams, templates loaded in accessible projects, template files, local docker images with name "${image}"\n\nArgument '${image}' was classified as an image, image~source, or loaded template reference.\n\n${TYPES}`,
      );
    const parsed = IG.images.parse(image);
    const name = f.name || parsed.name.split("/").pop();
    const labels = f.labels
      ? Object.fromEntries(f.labels.split(",").map((l) => l.split("=")))
      : { "app": name, "app.kubernetes.io/component": name, "app.kubernetes.io/instance": name };
    const annotations = { "openshift.io/generated-by": "OpenShiftNewApp" };
    const conf = IG.inside.config(pull.meta);
    const ports = Object.keys(conf.ports || {})
      .map((p) => /^(\d+)(?:\/(\w+))?/.exec(p))
      .map(([, n, proto = "tcp"]) => ({ containerPort: Number(n), protocol: proto.toUpperCase() }));
    if (!ports.length && pull.meta.port) ports.push({ containerPort: pull.meta.port, protocol: "TCP" });
    const env = (f.env || []).concat(pos.filter((p) => /^\w+=/.test(p))).map((kv) => {
      const at = kv.indexOf("=");
      return { name: kv.slice(0, at), value: kv.slice(at + 1) };
    });
    const made = [
      {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name, labels, annotations },
        spec: {
          replicas: 1,
          selector: { matchLabels: { deployment: name } },
          strategy: {},
          template: {
            metadata: { labels: { deployment: name }, annotations },
            spec: {
              containers: [
                Object.assign({ name, image }, env.length ? { env } : {}, ports.length ? { ports } : {}, {
                  resources: {},
                }),
              ],
            },
          },
        },
      },
    ];
    if (ports.length)
      made.push(
        /** @type {any} */ ({
          apiVersion: "v1",
          kind: "Service",
          metadata: { name, labels, annotations },
          spec: {
            ports: ports.map((p) => ({
              name: `${p.containerPort}-${p.protocol.toLowerCase()}`,
              port: p.containerPort,
              protocol: p.protocol,
              targetPort: p.containerPort,
            })),
            selector: { deployment: name },
          },
        }),
      );
    if (f.output) {
      x.dry = "client";
      const items = { apiVersion: "v1", kind: "List", items: made, metadata: {} };
      done(x, /** @type {any} */ ({ display: "list" }), items, "");
      return 0;
    }
    const age = duration(12 * 86400e3); // as `docker images` says of an image that was just pulled
    x.say(
      `--> Found container image ${IG.images.id(image).slice(0, 7)} (${age} old) from ${parsed.host || "Docker Hub"} for "${image}"\n\n    * An image stream tag will be created as "${name}:${parsed.tag}" that will track this image\n\n--> Creating resources${f["dry-run"] ? " (dry run)" : ""} ...\n`,
    );
    let failed = 0;
    x.dry = f["dry-run"] ? "client" : "";
    for (const o of made)
      try {
        const { K } = create(x, o);
        x.say(`    ${K.kind === "Service" ? "service" : K.display} "${name}" created${x.dry ? " (dry run)" : ""}\n`);
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        failed++;
        x.say(`    error: ${e.why}\n`);
      }
    if (failed) {
      x.say("--> Failed\n");
      return 1;
    }
    x.say(`--> Success${x.dry ? " (dry run)" : ""}\n`);
    if (ports.length)
      x.say(
        `    Application is not exposed. You can expose services to the outside world by executing one or more of the commands below:\n     'oc expose service/${name}' \n`,
      );
    return x.say("    Run 'oc status' to view your app.\n");
  };

  /* ================================================================ routes */
  /** The Route to a Service. o: {name, port, host, path, wildcard, tls, force: a port in any case} */
  function routeTo(x, service, o) {
    const svc = x.cl ? x.cl.get("Service", x.ns, service) : null;
    let { port } = o;
    if (!svc && !port) no("you need to provide a route port via --port when exposing a non-existent service");
    if (svc) {
      const list = svc.spec.ports || [];
      const tcp = list.find((p) => (p.protocol || "TCP") === "TCP");
      if (!tcp) no(`service "${service}" doesn't support TCP`);
      if (!port && (tcp.name || o.force)) port = tcp.name || String(list[0].targetPort ?? list[0].port);
    }
    const number = /^\d+$/.test(port || "");
    return {
      kind: "Route",
      apiVersion: "route.openshift.io/v1",
      metadata: { name: o.name || service, labels: Object.assign({}, svc ? svc.metadata.labels : {}, o.labels) },
      spec: Object.assign(
        {},
        o.host ? { host: o.host } : {},
        o.path ? { path: o.path } : {},
        port ? { port: { targetPort: number ? Number(port) : port } } : {},
        o.tls ? { tls: o.tls } : {},
        { to: Object.assign({ kind: "", name: service }, x.dry === "client" ? { weight: null } : {}) },
        o.wildcard ? { wildcardPolicy: o.wildcard } : {},
      ),
      status: {},
    };
  }
  const wildcardOf = (x) => {
    const v = x.f["wildcard-policy"];
    if (v && !/^(Subdomain|None)$/.test(v)) no('only "Subdomain" or "None" are supported for wildcard-policy');
    return v;
  };
  /** Sends a Route that oc has put together. */
  function sendRoute(x, o, what) {
    if (x.dry !== "client") openshift(x, "post routes.route.openshift.io");
    const made = Object.assign({}, o, {
      spec: Object.assign({}, o.spec, x.dry === "client" ? {} : { to: { kind: "Service", name: o.spec.to.name } }),
    });
    if (!Object.keys(made.metadata.labels).length) delete made.metadata.labels;
    const { K, o: sent } = create(x, made);
    done(x, K, sent, what, { own: x.dry === "client" });
    return 0;
  }
  COMMANDS["oc expose"] = (x) => {
    const { f, pos } = x;
    if (!pos.length && !(f.filename || []).length) return COMMANDS.expose(x);
    x.connect();
    if (pos.length > 1 && pos[0].includes("/")) no(`multiple resources provided: [${pos.join(" ")}]`);
    const { items, errors } = objects(x, pos, {});
    if (errors.length) throw errors[0];
    const [{ K, name }] = items;
    if (K.kind !== "Service") {
      // a Deployment, a pod … gets a Service, as with kubectl
      return COMMANDS.expose(x);
    }
    x.dry = dryOf(x);
    if (f.type) no("cannot use --type when exposing route");
    if (f.protocol) no("cannot use --protocol when exposing route");
    if (f["external-ip"]) no("cannot use --external-ip when exposing route");
    const labels = Object.fromEntries(
      (f.labels || "")
        .split(",")
        .filter(Boolean)
        .map((l) => l.split("=")),
    );
    const o = {
      name: f.name,
      port: f.port,
      host: f.hostname,
      path: f.path,
      wildcard: wildcardOf(x),
      labels,
      force: true,
    };
    return sendRoute(x, routeTo(x, name, o), "exposed");
  };
  for (const termination of ["edge", "passthrough", "reencrypt"]) {
    NEEDS[`create route ${termination}`] = ["service"];
    COMMANDS[`oc create route ${termination}`] = (x) => {
      const { f, pos } = x;
      if (pos.length > 1) no(`exactly one NAME is required, got ${pos.length}`);
      x.dry = dryOf(x);
      x.connect();
      const read = (name) => (f[name] ? x.file(f[name], f[name], (why) => no(`open ${f[name]}: ${why}`)) : undefined);
      const tls = {
        caCertificate: read("ca-cert"),
        certificate: read("cert"),
        destinationCACertificate: read("dest-ca-cert"),
        insecureEdgeTerminationPolicy: f["insecure-policy"],
        key: read("key"),
        termination,
      };
      for (const [k, v] of Object.entries(tls)) if (v === undefined) delete tls[k];
      const o = { name: pos[0], port: f.port, host: f.hostname, path: f.path, wildcard: wildcardOf(x), tls };
      return sendRoute(x, routeTo(x, f.service.replace(/^(svc|services?)\//, ""), o), "created");
    };
  }

  /* ================================================================ status */
  const since = (x, at) => duration(Math.max(0, x.now() - Date.parse(at))).replace(/^\w/, (c) => c.toLowerCase());
  /** " - 2 pods", " - 0/1 pods growing to 1": ready, there and wanted, with the restarts. */
  function podsText({ ready, actual, wanted }, restarts = 0, empty = false) {
    const warn = restarts > 0 ? ` (warning: ${restarts} restarts)` : "";
    if (ready === wanted && !ready && !empty) return "";
    const text = ready !== wanted ? `${ready}/${wanted} pods` : ready === 1 ? "1 pod" : `${ready} pods`;
    const change = wanted < actual ? ` reducing to ${wanted}` : wanted > actual ? ` growing to ${wanted}` : "";
    return ` - ${text}${ready || wanted ? warn : ""}${change}`;
  }
  const imagesOf = (spec) => (spec.containers || []).map((c) => c.image).join(", ");
  /** The address of a Route with what the router does to it. */
  function routeText(r) {
    const { host = "", path = "", port, tls } = r.spec;
    if (!host) return `route/${r.metadata.name} has no host set`;
    const at = `${host}${path}`;
    const how = !tls
      ? ""
      : tls.termination !== "edge"
        ? ` (${tls.termination})`
        : { Redirect: " (redirects)", Allow: " (and http)" }[tls.insecureEdgeTerminationPolicy] || "";
    return `${tls ? "https" : "http"}://${at}${how}${port ? ` to pod port ${port.targetPort}` : ""}`;
  }
  /** ":80 -> 8080", " ports 80->web, 443->websecure" */
  function portsText({ type, clusterIP, ports = [] }) {
    const own = (p) => String(type === "NodePort" ? p.nodePort : p.port);
    if (!ports.length) return " no ports";
    if (ports.length === 1) {
      const [p] = ports;
      const to = String(p.targetPort ?? p.port);
      return clusterIP === "None" || own(p) === to ? `:${own(p)}` : `:${own(p)} -> ${to}`;
    }
    return ` ports ${ports.map((p) => (clusterIP === "None" ? own(p) : p.targetPort === p.port ? String(p.port) : `${own(p)}->${p.targetPort}`)).join(", ")}`;
  }
  /** What oc status finds wrong: {level: "error" | "warning" | "info", text, more} */
  function marksOf(x, ns, all) {
    const { cl } = x;
    const out = [];
    for (const pod of all.Pod) {
      const { name } = pod.metadata;
      for (const s of (pod.status || {}).containerStatuses || []) {
        const c = pod.spec.containers.find((y) => y.name === s.name) || {};
        const which = pod.spec.containers.length > 1 ? `container "${s.name}" in ` : "";
        const { runAsUser, runAsNonRoot } = Object.assign({}, pod.spec.securityContext, c.securityContext);
        const last = ((s.lastState || {}).terminated || {}).finishedAt;
        if (((s.state || {}).waiting || {}).reason === "CrashLoopBackOff")
          out.push({
            level: "error",
            text: `${which}pod/${name} is crash-looping`,
            more:
              `The container is starting and exiting repeatedly. This usually means the container is unable\nto start, misconfigured, or limited by security restrictions. Check the container logs with\n\n  oc logs ${name} -c ${s.name}\n` +
              (runAsNonRoot || runAsUser
                ? `\nCurrent security policy prevents your containers from being run as the root user. Some images\nmay fail expecting to be able to change ownership or permissions on directories. Your admin\ncan grant you access to run containers that need to run as the root user with this command:\n\n  oc adm policy add-scc-to-user anyuid -n ${ns} -z ${pod.spec.serviceAccountName || "default"}\n`
                : ""),
          });
        else if (s.restartCount && last && x.now() - Date.parse(last) < 600e3)
          out.push({ level: "warning", text: `${which}pod/${name} has restarted within the last 10 minutes` });
      }
      for (const v of pod.spec.volumes || [])
        if (v.secret && !v.secret.optional && !cl.get("Secret", ns, v.secret.secretName))
          out.push({
            level: "warning",
            text: `pod/${name} is attempting to mount a missing secret secret/${v.secret.secretName}`,
          });
    }
    for (const r of all.Route) {
      const { name } = r.spec.to;
      const svc = all.Service.find((s) => s.metadata.name === name);
      if (!svc)
        out.push({
          level: "warning",
          text: `route/${r.metadata.name} is supposed to route traffic to svc/${name} but svc/${name} doesn't exist.`,
        });
      else if (!r.spec.port) {
        if ((svc.spec.ports || []).length > 1)
          out.push({
            level: "warning",
            text: `route/${r.metadata.name} doesn't have a port specified and is routing traffic to svc/${name} which uses multiple ports.`,
          });
      } else {
        const to = r.spec.port.targetPort;
        const [first] = svc.spec.ports || [];
        if (typeof to === "string" && first && !svc.spec.ports.some((p) => p.name === to))
          out.push({
            level: "warning",
            text: `route/${r.metadata.name} has a named port specified ("${to}") but svc/${name} has no such named port.`,
            more: `try: oc patch route/${r.metadata.name} -p '{"spec":{"port":{"targetPort": ${JSON.stringify(first.targetPort ?? first.port)}}}}'`,
            near: true,
          });
      }
    }
    for (const kind of ["StatefulSet", "Deployment", "DaemonSet"])
      for (const o of all[kind])
        if (!(o.spec.template.spec.containers || []).some((c) => c.livenessProbe)) {
          const label = `${KINDS[kind].singular}/${o.metadata.name}`;
          out.push({
            level: "info",
            text: `${label} has no liveness probe to verify pods are still running.`,
            more: `try: oc set probe ${label} --liveness ...`,
            near: true,
          });
        }
    return out;
  }
  COMMANDS["oc status"] = (x) => {
    const { f, pos } = x;
    if (pos.length) usage(x, "no arguments should be provided");
    const cl = x.connect();
    const { ns } = x;
    const every = f["all-namespaces"];
    if (every) no(IG.t("ℹ oc status -A はこのシミュレータにはありません。oc get all -A を使ってください。"));
    if (!projectsOf(cl, x.user).includes(ns)) {
      if (!f.namespace && !projectsOf(cl, x.user).length)
        return x.say(
          "You don't have any projects. You can try to create a new project, by running\n\n    oc new-project <projectname>\n\n",
        );
      no(`you do not have rights to view project "${ns}" specified in your config or the project doesn't exist`);
    }
    /** @type {any} */
    const all = {};
    for (const kind of ["Service", "Route", "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "Pod"])
      all[kind] = (kind === "Route" && !cl.openshift ? [] : cl.every(kind, ns)).sort((a, b) =>
        a.metadata.name < b.metadata.name ? -1 : 1,
      );
    const ownedBy = (o, owner) => (o.metadata.ownerReferences || []).some((r) => r.uid === owner.metadata.uid);
    const restartsOf = (test) =>
      all.Pod.filter(test).reduce(
        (n, p) => n + ((p.status || {}).containerStatuses || []).reduce((m, s) => m + (s.restartCount || 0), 0),
        0,
      );
    /** The lines about one workload. */
    const LINES = {
      Deployment(o) {
        const sets = all.ReplicaSet.filter((r) => ownedBy(r, o))
          .map((r) => ({ r, rev: Number((r.metadata.annotations || {})["deployment.kubernetes.io/revision"] || 0) }))
          .sort((a, b) => b.rev - a.rev);
        return [`deployment/${o.metadata.name} deploys ${imagesOf(o.spec.template.spec)}`].concat(
          sets.map(({ r, rev }, i) => {
            const s = r.status || {};
            const pods = { ready: s.readyReplicas || 0, actual: s.replicas || 0, wanted: r.spec.replicas || 0 };
            const at = since(x, r.metadata.creationTimestamp);
            return i
              ? `  deployment #${rev} deployed ${at} ago${podsText(pods)}`
              : `  deployment #${rev} running for ${at}${podsText(
                  pods,
                  restartsOf((p) => ownedBy(p, r)),
                )}`;
          }),
        );
      },
      StatefulSet(o) {
        const s = o.status || {};
        const pods = { ready: s.readyReplicas || 0, actual: s.replicas || 0, wanted: o.spec.replicas ?? 1 };
        return [
          `statefulset/${o.metadata.name} manages ${imagesOf(o.spec.template.spec)}`,
          `  created ${since(x, o.metadata.creationTimestamp)} ago${podsText(
            pods,
            restartsOf((p) => ownedBy(p, o)),
          )}`,
        ];
      },
      DaemonSet(o) {
        const s = o.status || {};
        const pods = {
          ready: s.numberReady || 0,
          actual: s.currentNumberScheduled || 0,
          wanted: s.desiredNumberScheduled || 0,
        };
        return [
          `daemonset/${o.metadata.name} manages ${imagesOf(o.spec.template.spec)}`,
          `  generation #${o.metadata.generation || 1} running for ${since(x, o.metadata.creationTimestamp)}${podsText(
            pods,
            restartsOf((p) => ownedBy(p, o)),
          )}`,
        ];
      },
      ReplicaSet(o) {
        const s = o.status || {};
        const pods = { ready: s.readyReplicas || 0, actual: s.replicas || 0, wanted: o.spec.replicas ?? 1 };
        return [
          `rs/${o.metadata.name} manages ${imagesOf(o.spec.template.spec)}`,
          `  created ${since(x, o.metadata.creationTimestamp)} ago${podsText(pods)}`,
        ];
      },
      Job(o) {
        const s = o.status || {};
        return [
          `job/${o.metadata.name} manages ${imagesOf(o.spec.template.spec)}`,
          `  created ${since(x, o.metadata.creationTimestamp)} ago ${s.succeeded || 0}/${o.spec.completions ?? 1} completed ${s.active || 0} running`,
        ];
      },
      Pod: (o) => [`pod/${o.metadata.name} runs ${imagesOf(o.spec)}`],
    };
    const shown = new Set();
    /** What stands on its own: pods and ReplicaSets of something else are told there. */
    const free = (o) => !shown.has(o.metadata.uid) && !(o.metadata.ownerReferences || []).length;
    let text = `In project ${ns} on server ${cl.server}\n`;
    const block = (lines, indent = "") => lines.map((l) => `${indent}${l}\n`).join("");
    for (const svc of all.Service) {
      const { clusterIP, selector, type, externalName } = svc.spec;
      const label = `svc/${svc.metadata.name}`;
      const routes = all.Route.filter((r) => r.spec.to.name === svc.metadata.name).map(routeText);
      const head = routes.length
        ? `${routes[0]} (${label})`
        : type === "ExternalName"
          ? `${label} - ${externalName}`
          : type === "NodePort"
            ? `${label} (all nodes)${portsText(svc.spec)}`
            : clusterIP === "None"
              ? `${label} (headless)${portsText(svc.spec)}`
              : `${label} - ${clusterIP}${portsText(svc.spec)}`;
      text += "\n" + block([head, ...routes.slice(1)]);
      if (!selector || !Object.keys(selector).length) continue;
      const sel = { matchLabels: selector };
      for (const kind of ["StatefulSet", "Deployment", "DaemonSet", "ReplicaSet", "Pod"])
        for (const o of all[kind].filter(free)) {
          const { labels } = kind === "Pod" ? o.metadata : o.spec.template.metadata || {};
          if (!selects(sel, labels || {})) continue;
          shown.add(o.metadata.uid);
          text += block(LINES[kind](o), "  ");
        }
    }
    for (const kind of ["Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "Pod"])
      for (const o of all[kind])
        if (free(o) || (kind === "Job" && !shown.has(o.metadata.uid))) text += "\n" + block(LINES[kind](o));
    const marks = marksOf(x, ns, all);
    const of = (level) => marks.filter((m) => m.level === level);
    const [errors, warnings, infos] = ["error", "warning", "info"].map(of);
    const listOf = (title, list) => {
      text += `\n${title}:\n`;
      for (const m of list) {
        text += `  * ${m.text}\n`;
        if (!m.more || !f.suggest) continue;
        const lines = m.more.split("\n").map((l) => `    ${l}`);
        text += m.near ? lines.join("\n") + "\n" : `\n${lines.join("\n")}\n`;
      }
    };
    if (errors.length) listOf("Errors", errors);
    if (f.suggest && warnings.length) listOf("Warnings", warnings);
    if (f.suggest && infos.length) listOf("Info", infos);
    if (!f.suggest && !errors.length && (warnings.length || infos.length)) text += "\n";
    text += "\n";
    const count = (n, word) => (n ? [`${n} ${word}${n === 1 ? "" : "s"}`] : []);
    const found = [
      count(errors.length, "error"),
      count(warnings.length, "warning"),
      count(infos.length, "info"),
    ].flat();
    if (!f.suggest && found.length)
      text += `${found.join(", ")} identified, use 'oc status --suggest' to see details.\n`;
    else if (!all.Service.length && !all.Deployment.length)
      text +=
        "You have no services, deployment configs, or build configs.\nRun 'oc new-app' to create an application.\n";
    else text += "View details with 'oc describe <resource>/<name>' or list resources with 'oc get all'.\n";
    return x.say(text);
  };

  /* ================================================================ extract */
  COMMANDS["oc extract"] = (x) => {
    const { f, pos, ctx, sh } = x;
    if (!pos.length && !(f.filename || []).length)
      no(
        "You must provide one or more resources by argument or filename.\nExample resource specifications include:\n   '-f rsrc.yaml'\n   '--filename=rsrc.json'\n   '<resource> <name>'\n   '<resource>'",
      );
    for (const p of pos) if (!p.includes("/")) no(`the argument "${p}" must be RESOURCE/NAME`);
    x.connect();
    const to = f.to === undefined ? "." : f.to;
    const dir = ctx.resolve(to);
    if (to !== "-" && !ctx.vfs.isDir(dir)) {
      if (!f.confirm) no(`use --confirm if you want to create target directory: stat ${to}: no such file or directory`);
      if (!sh.canWrite(dir)) no(`mkdir ${to}: permission denied`);
      ctx.vfs.mkdirp(dir, { owner: ctx.user });
    }
    const { items, errors } = objects(x, pos, {});
    if (errors.length) throw errors[0];
    let some = 0;
    let bad = 0;
    for (const { K, name, o } of items) {
      if (!/^(Secret|ConfigMap)$/.test(K.kind)) {
        x.err(`warning: ${K.group}/${K.version}, Resource=${K.plural}/${name} does not support extraction\n`);
        continue;
      }
      some++;
      const text = (k) => (K.kind === "Secret" ? U.unb64(o.data[k]) : o.data[k]);
      for (const k of Object.keys(o.data || {}).sort()) {
        if (f.keys && !f.keys.includes(k)) continue;
        if (to === "-") {
          x.err(`# ${k}\n`);
          x.say(text(k).replace(/\n?$/, "\n"));
          continue;
        }
        const shown = to === "." ? k : VFS.norm(k, to, to);
        const path = VFS.norm(k, dir);
        if (ctx.vfs.exists(path) && !f.confirm) {
          x.err(`error: ${k}: file exists, pass --confirm to overwrite\n`);
          bad = 1;
          continue;
        }
        if (!sh.canWrite(path)) {
          x.err(`error: ${k}: open ${shown}: permission denied\n`);
          bad = 1;
          continue;
        }
        ctx.vfs.write(path, text(k), { owner: ctx.user, mode: 0o600 });
        x.say(shown + "\n");
      }
    }
    if (!some) no("you must specify at least one resource to extract");
    return bad;
  };

  /* ================================================================ policy */
  const RBAC = "rbac.authorization.k8s.io";
  const GRANT = "must specify at least two arguments: <role> <group> [group]...";
  const list = (names) => (names.length === 1 ? quoted(names[0]) : `[${names.map(quoted).join(" ")}]`);
  /** The people whom a command names, as the subjects of a binding: users, or groups, and the accounts of -z. */
  function peopleOf(x, names, group) {
    const subjects = names.map((name) => {
      const [, ns, sa] = /^system:serviceaccount:([^:]+):([^:]+)$/.exec(name) || [];
      if (sa && !group) return { kind: "ServiceAccount", name: sa, namespace: ns };
      return { apiGroup: RBAC, kind: group ? "Group" : "User", name };
    });
    const accounts = (x.f.serviceaccount || []).map((name) => ({ kind: "ServiceAccount", name, namespace: x.ns }));
    return subjects.concat(accounts);
  }
  const same = (a, b) => a.kind === b.kind && a.name === b.name && (a.namespace || "") === (b.namespace || "");
  /** One of the commands that give a role to people or take it from them. it: {add, group, wide (in the whole cluster),
   * scc} */
  function policy(it) {
    return (x) => {
      const { f, pos } = x;
      const [role, ...names] = pos;
      const word = it.scc ? "scc" : "role";
      if (it.group && pos.length < 2) no(`you ${GRANT.replace("role", word)}`);
      if (!role) no(`you must specify a ${word}`);
      const people = names.concat(f.serviceaccount || []);
      if (!people.length) no("you must specify at least one user or service account");
      const cl = x.connect();
      x.dry = dryOf(x);
      const wide = it.wide || it.scc;
      const K = wide ? KINDS.ClusterRoleBinding : KINDS.RoleBinding;
      const ns = wide ? null : x.ns;
      const own = f["role-namespace"];
      const R = own ? KINDS.Role : KINDS.ClusterRole;
      const to = it.scc ? `system:openshift:scc:${role}` : role;
      if (it.scc) allow(x, "get", K, null, to);
      else allow(x, "list", K, ns);
      const subjects = peopleOf(x, names, it.group);
      const all = cl.every(K.kind, ns).filter((b) => b.roleRef.kind === R.kind && b.roleRef.name === to);
      const said = (K2, name, verb) => {
        const dry = x.dry ? ` (${x.dry === "server" ? "server " : ""}dry run)` : "";
        if (!f.output) x.say(`${K2.display}/${name} ${verb}: ${list(people)}${dry}\n`);
      };
      if (it.add) {
        // a role that is not there is given all the same, with a warning
        if (!it.scc && !cl.get(R.kind, own ? x.ns : null, to)) x.err(`Warning: role '${to}' not found\n`);
        for (const s of subjects)
          if (s.kind === "ServiceAccount" && !cl.get("ServiceAccount", s.namespace, s.name))
            x.err(`Warning: ServiceAccount '${s.name}' not found\n`);
        const wanted = f["rolebinding-name"] || (it.scc ? to : "");
        const there = wanted && cl.get(K.kind, ns, wanted);
        if (there && there.roleRef.name !== to)
          no(`rolebinding ${wanted} found for role ${there.roleRef.name}, not ${to}`);
        // the same people have it already: nothing changes
        const has = all.some((b) => subjects.every((s) => (b.subjects || []).some((y) => same(s, y))));
        let name = wanted || to;
        for (let i = 0; !wanted && cl.get(K.kind, ns, name); i++) name = `${to}-${i}`;
        const made = there
          ? Object.assign({}, there, {
              subjects: (there.subjects || []).concat(
                subjects.filter((s) => !(there.subjects || []).some((y) => same(s, y))),
              ),
            })
          : {
              apiVersion: `${RBAC}/v1`,
              kind: K.kind,
              metadata: Object.assign({ name }, ns ? { namespace: ns } : {}),
              roleRef: { apiGroup: RBAC, kind: R.kind, name: to },
              subjects,
            };
        let sent = made;
        if ((!has || there) && x.dry !== "client") {
          allow(x, there ? "update" : "create", K, ns, there ? name : undefined);
          sent = cl.send(made, ns, {
            replace: !!there,
            create: !there,
            quiet: true,
            dry: !!x.dry,
            user: x.user,
          }).object;
        }
        if (f.output) done(x, K, sent, "added");
        else if (x.dry) said(K, name, "added");
        else said(R, to, "added");
        // the pods that are there keep what they were made with
        const stuck = cl.pods.filter(
          (p) =>
            it.scc &&
            !x.dry &&
            subjects.some((s) => s.namespace === p.ns && s.name === (p.spec.serviceAccountName || "default")),
        );
        if (stuck.length)
          x.err(
            `ℹ ${IG.t("いまある Pod は作られたときの SCC のままです。{0} で作り直すと、新しい SCC が使われます。", { 0: stuck[0].owner ? `oc rollout restart deployment/${stuck[0].owner}` : `oc delete pod ${stuck[0].name}` })}\n`,
          );
        return 0;
      }
      const hit = all.filter((b) => (b.subjects || []).some((y) => subjects.some((s) => same(s, y))));
      if (it.scc && !all.length) throw refusal("NotFound", `${K.full} "${to}" not found`);
      if (!hit.length) no(`unable to find target [${people.join(" ")}]`);
      for (const b of hit) {
        const left = b.subjects.filter((y) => !subjects.some((s) => same(s, y)));
        const { name } = b.metadata;
        allow(x, left.length ? "update" : "delete", K, ns, name);
        if (x.dry) continue;
        if (left.length) cl.send(Object.assign({}, b, { subjects: left }), ns, { replace: true, quiet: true });
        else cl.remove(K.kind, ns, name);
      }
      if (f.output) done(x, K, hit[0], "removed");
      else said(x.dry ? K : R, x.dry ? hit[0].metadata.name : to, "removed");
      return 0;
    };
  }
  /** Takes every role in the project from users or groups. */
  const expel = (group) => (x) => {
    const { pos } = x;
    const word = group ? "group" : "user";
    if (!pos.length) no(`you must specify at least one argument: <${word}> [${word}]...`);
    const cl = x.connect();
    allow(x, "list", KINDS.RoleBinding, x.ns);
    const gone = [];
    for (const b of cl.every("RoleBinding", x.ns)) {
      const out = (b.subjects || []).filter((s) => s.kind === (group ? "Group" : "User") && pos.includes(s.name));
      if (!out.length) continue;
      const left = b.subjects.filter((s) => !out.includes(s));
      if (left.length) cl.send(Object.assign({}, b, { subjects: left }), x.ns, { replace: true, quiet: true });
      else cl.remove("RoleBinding", x.ns, b.metadata.name);
      gone.push(`Removing ${b.roleRef.name} from ${word}s [${out.map((s) => s.name).join(" ")}] in project ${x.ns}.`);
    }
    const title = group ? "Groups" : "Users";
    if (!gone.length) return x.say(`${title} [${pos.join(" ")}] were not bound to roles in project ${x.ns}.\n`);
    return x.say(gone.join("\n") + "\n");
  };
  COMMANDS["oc policy who-can"] = (x) => {
    const { f, pos } = x;
    if (pos.length < 2 || pos.length > 3)
      no("you must specify two or three arguments: verb, resource, and optional resourceName");
    const cl = openshift(x, "post localresourceaccessreviews.authorization.openshift.io");
    const [verb, word, name] = pos;
    const K = IG.kubectl.kindOf(x, word);
    const ns = f["all-namespaces"] || !K.ns ? null : x.ns;
    const users = new Set();
    const groups = new Set();
    for (const b of cl.every("ClusterRoleBinding", null).concat(ns ? cl.every("RoleBinding", ns) : [])) {
      const role = cl.get(b.roleRef.kind, b.roleRef.kind === "Role" ? ns : null, b.roleRef.name);
      const fits = cl
        .rulesOf(role)
        .some(
          (r) =>
            [verb, "*"].some((v) => (r.verbs || []).includes(v)) &&
            [K.group, "*"].some((g) => (r.apiGroups || []).includes(g)) &&
            [K.plural, "*"].some((p) => (r.resources || []).includes(p)) &&
            (!(r.resourceNames || []).length || r.resourceNames.includes(name)),
        );
      for (const s of fits ? b.subjects || [] : [])
        if (s.kind === "Group") groups.add(s.name);
        else users.add(s.kind === "User" ? s.name : `system:serviceaccount:${s.namespace || ns}:${s.name}`);
    }
    for (const [user, u] of Object.entries(cl.users)) if (u.admin) users.add(user);
    const lines = (set) =>
      [...set]
        .sort()
        .map((n, i) => `${i ? "        " : ""}${n}\n`)
        .join("") || "none\n";
    return x.say(
      `resourceaccessreviewresponse.authorization.openshift.io/<unknown> \n\nNamespace: ${ns || "<all>"}\nVerb:      ${verb}\nResource:  ${K.full}${name ? `\nName:      ${name}` : ""}\n\nUsers:  ${lines(users)}\nGroups: ${lines(groups)}\n`,
    );
  };
  for (const [name, it] of Object.entries({
    "role-to-user": { add: true },
    "role-to-group": { add: true, group: true },
    "cluster-role-to-user": { add: true, wide: true },
    "cluster-role-to-group": { add: true, wide: true, group: true },
    "scc-to-user": { add: true, scc: true },
    "scc-to-group": { add: true, scc: true, group: true },
    "role-from-user": {},
    "role-from-group": { group: true },
    "cluster-role-from-user": { wide: true },
    "cluster-role-from-group": { wide: true, group: true },
    "scc-from-user": { scc: true },
    "scc-from-group": { scc: true, group: true },
  }))
    COMMANDS[`oc adm policy ${it.add ? "add" : "remove"}-${name}`] = policy(it);
  COMMANDS["oc adm policy remove-user"] = expel(false);
  COMMANDS["oc adm policy remove-group"] = expel(true);
  COMMANDS["oc adm policy who-can"] = COMMANDS["oc policy who-can"];
  for (const path of Object.keys(COMMANDS))
    if (path.startsWith("oc adm policy ") && `oc policy ${path.slice(14)}` in FLAGS)
      COMMANDS[`oc policy ${path.slice(14)}`] = COMMANDS[path];
  IG.commands.oc = (argv, ctx) => IG.kubectl.run(argv, ctx, "oc");
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
