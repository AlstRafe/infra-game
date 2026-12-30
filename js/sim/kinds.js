/* What the API server of a cluster knows about its kinds of objects: their names (kubectl api-resources), their fields
 * (kubetypes.js), what it refuses and what it fills in. The words are those of Kubernetes 1.37. */
(function (IG) {
  "use strict";
  const U = IG.util;

  // plural, short names, version, "ns" or "-" (not in a namespace), kind; in the order of kubectl api-resources
  const TABLE = `
bindings - v1 ns Binding
componentstatuses cs v1 - ComponentStatus
configmaps cm v1 ns ConfigMap
endpoints ep v1 ns Endpoints
events ev v1 ns Event
limitranges limits v1 ns LimitRange
namespaces ns v1 - Namespace
nodes no v1 - Node
persistentvolumeclaims pvc v1 ns PersistentVolumeClaim
persistentvolumes pv v1 - PersistentVolume
pods po v1 ns Pod
podtemplates - v1 ns PodTemplate
replicationcontrollers rc v1 ns ReplicationController
resourcequotas quota v1 ns ResourceQuota
secrets - v1 ns Secret
serviceaccounts sa v1 ns ServiceAccount
services svc v1 ns Service
mutatingadmissionpolicies - admissionregistration.k8s.io/v1 - MutatingAdmissionPolicy
mutatingadmissionpolicybindings - admissionregistration.k8s.io/v1 - MutatingAdmissionPolicyBinding
mutatingwebhookconfigurations - admissionregistration.k8s.io/v1 - MutatingWebhookConfiguration
validatingadmissionpolicies - admissionregistration.k8s.io/v1 - ValidatingAdmissionPolicy
validatingadmissionpolicybindings - admissionregistration.k8s.io/v1 - ValidatingAdmissionPolicyBinding
validatingwebhookconfigurations - admissionregistration.k8s.io/v1 - ValidatingWebhookConfiguration
customresourcedefinitions crd,crds apiextensions.k8s.io/v1 - CustomResourceDefinition
apiservices - apiregistration.k8s.io/v1 - APIService
controllerrevisions - apps/v1 ns ControllerRevision
daemonsets ds apps/v1 ns DaemonSet
deployments deploy apps/v1 ns Deployment
replicasets rs apps/v1 ns ReplicaSet
statefulsets sts apps/v1 ns StatefulSet
selfsubjectreviews - authentication.k8s.io/v1 - SelfSubjectReview
tokenreviews - authentication.k8s.io/v1 - TokenReview
localsubjectaccessreviews - authorization.k8s.io/v1 ns LocalSubjectAccessReview
selfsubjectaccessreviews - authorization.k8s.io/v1 - SelfSubjectAccessReview
selfsubjectrulesreviews - authorization.k8s.io/v1 - SelfSubjectRulesReview
subjectaccessreviews - authorization.k8s.io/v1 - SubjectAccessReview
horizontalpodautoscalers hpa autoscaling/v2 ns HorizontalPodAutoscaler
cronjobs cj batch/v1 ns CronJob
jobs - batch/v1 ns Job
certificatesigningrequests csr certificates.k8s.io/v1 - CertificateSigningRequest
leases - coordination.k8s.io/v1 ns Lease
endpointslices - discovery.k8s.io/v1 ns EndpointSlice
flowschemas - flowcontrol.apiserver.k8s.io/v1 - FlowSchema
prioritylevelconfigurations - flowcontrol.apiserver.k8s.io/v1 - PriorityLevelConfiguration
ingressclasses - networking.k8s.io/v1 - IngressClass
ingresses ing networking.k8s.io/v1 ns Ingress
ipaddresses ip networking.k8s.io/v1 - IPAddress
networkpolicies netpol networking.k8s.io/v1 ns NetworkPolicy
servicecidrs - networking.k8s.io/v1 - ServiceCIDR
runtimeclasses - node.k8s.io/v1 - RuntimeClass
poddisruptionbudgets pdb policy/v1 ns PodDisruptionBudget
clusterrolebindings - rbac.authorization.k8s.io/v1 - ClusterRoleBinding
clusterroles - rbac.authorization.k8s.io/v1 - ClusterRole
rolebindings - rbac.authorization.k8s.io/v1 ns RoleBinding
roles - rbac.authorization.k8s.io/v1 ns Role
deviceclasses - resource.k8s.io/v1 - DeviceClass
resourceclaims - resource.k8s.io/v1 ns ResourceClaim
resourceclaimtemplates - resource.k8s.io/v1 ns ResourceClaimTemplate
resourceslices - resource.k8s.io/v1 - ResourceSlice
priorityclasses pc scheduling.k8s.io/v1 - PriorityClass
csidrivers - storage.k8s.io/v1 - CSIDriver
csinodes - storage.k8s.io/v1 - CSINode
csistoragecapacities - storage.k8s.io/v1 ns CSIStorageCapacity
storageclasses sc storage.k8s.io/v1 - StorageClass
volumeattachments - storage.k8s.io/v1 - VolumeAttachment
volumeattributesclasses vac storage.k8s.io/v1 - VolumeAttributesClass
`;
  const OPENSHIFT = `
projects - project.openshift.io/v1 - Project
routes - route.openshift.io/v1 ns Route
buildconfigs bc build.openshift.io/v1 ns BuildConfig
builds - build.openshift.io/v1 ns Build
clusteroperators co config.openshift.io/v1 - ClusterOperator
clusterversions - config.openshift.io/v1 - ClusterVersion
deploymentconfigs dc apps.openshift.io/v1 ns DeploymentConfig
imagestreams is image.openshift.io/v1 ns ImageStream
securitycontextconstraints scc security.openshift.io/v1 - SecurityContextConstraints
`;
  // what the lab makes work; the others can only be kept, listed and deleted
  const WORKS =
    /^(ConfigMap|Endpoints|Event|LimitRange|Namespace|Node|PersistentVolumeClaim|PersistentVolume|Pod|ResourceQuota|Secret|ServiceAccount|Service|DaemonSet|Deployment|ReplicaSet|StatefulSet|HorizontalPodAutoscaler|CronJob|Job|EndpointSlice|IngressClass|Ingress|NetworkPolicy|PodDisruptionBudget|ClusterRoleBinding|ClusterRole|RoleBinding|Role|PriorityClass|StorageClass|ControllerRevision|Project|Route)$/;

  /** Kind → {kind, plural, singular, short, group, version, api, ns, display ("deployment.apps"), full
   * ("deployments.apps"), openshift, works} */
  const KINDS = {};
  const WORDS = {}; // every word that names a kind → its plural
  const rows = (text, openshift) =>
    text
      .trim()
      .split("\n")
      .map((line) => {
        const [plural, short, api, where, kind] = line.split(" ");
        const [version, group = ""] = api.split("/").reverse();
        const singular = kind.toLowerCase();
        const dot = group ? "." + group : "";
        const k = {
          kind,
          plural,
          singular,
          short: short === "-" ? [] : short.split(","),
          group,
          version,
          api,
          ns: where === "ns",
          display: singular + dot,
          full: plural + dot,
          openshift,
          works: WORKS.test(kind),
        };
        KINDS[kind] = k;
        for (const w of [plural, singular, ...k.short])
          for (const more of ["", dot, `.${version}${dot || "."}`]) if (!(w + more in WORDS)) WORDS[w + more] = plural;
        return k;
      });
  const LIST = rows(TABLE, false).concat(rows(OPENSHIFT, true));
  WORDS.all = "all";
  const PLURALS = Object.fromEntries(LIST.map((k) => [k.plural, k]));

  /* ================================================================ names */
  const DOTS = {
    ok: (s) => s.length <= 253 && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/.test(s),
    why: "a lowercase RFC 1123 subdomain must consist of lower case alphanumeric characters, '-' or '.', and must start and end with an alphanumeric character (e.g. 'example.com', regex used for validation is '[a-z0-9]([-a-z0-9]*[a-z0-9])?(\\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*')",
  };
  const LABEL = {
    ok: (s) => s.length <= 63 && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(s),
    why: "a lowercase RFC 1123 label must consist of lower case alphanumeric characters or '-', and must start and end with an alphanumeric character (e.g. 'my-name',  or '123-abc', regex used for validation is '[a-z0-9]([-a-z0-9]*[a-z0-9])?')",
  };
  const PATH = { ok: (s) => !/[/%]|^\.\.?$/.test(s), why: "may not contain '/' or '%'" };
  const NAME_OF = { Service: LABEL, Namespace: LABEL, Role: PATH, RoleBinding: PATH };
  Object.assign(NAME_OF, { ClusterRole: PATH, ClusterRoleBinding: PATH });
  const VALUE = /^(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])?$/;
  const VALUE_WHY =
    "a valid label must be an empty string or consist of alphanumeric characters, '-', '_' or '.', and must start and end with an alphanumeric character (e.g. 'MyValue',  or 'my_value',  or '12345', regex used for validation is '(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])?')";
  const KEY_WHY =
    "must consist of alphanumeric characters, '-', '_' or '.', and must start and end with an alphanumeric character (e.g. 'MyName',  or 'my.name',  or '123-abc', regex used for validation is '([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9]')";
  /** What is wrong with the name of an object, or "". */
  function nameProblem(kind, name) {
    const rule = NAME_OF[kind] || DOTS;
    if (rule.ok(name)) return "";
    if (name.length > 63 && rule !== DOTS && rule !== PATH) return "must be no more than 63 characters";
    return rule.why;
  }
  /** What is wrong with the key of a label, an annotation, a taint or the name of a resource (domain/name). */
  function keyProblems(key) {
    const parts = key.split("/");
    if (parts.length > 2)
      return [`a qualified name ${KEY_WHY} with an optional DNS subdomain prefix and '/' (e.g. 'example.com/MyName')`];
    const name = parts.pop();
    const out = [];
    if (parts.length && !DOTS.ok(parts[0])) out.push(`prefix part ${parts[0] ? DOTS.why : "must be non-empty"}`);
    if (!name) out.push("name part must be non-empty");
    else if (name.length > 63) out.push("name part must be no more than 63 characters");
    if (!/^([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9]$/.test(name)) out.push(`name part ${KEY_WHY}`);
    return out;
  }
  const keyProblem = (key) => keyProblems(key).join("; ");
  /** Where a text stops being base64, as Go counts it, or -1. */
  function notBase64(s) {
    const end = (i) => s[i] === "\n" || s[i] === "\r";
    for (let i = 0; i < s.length;) {
      for (let j = 0; j < 4; j++) {
        while (end(i)) i++;
        if (i >= s.length) {
          if (j) return i - j;
          return -1;
        }
        if (/[A-Za-z0-9+/]/.test(s[i++])) continue;
        if (s[i - 1] !== "=" || j < 2) return i - 1;
        if (j === 2) {
          while (end(i)) i++;
          if (i >= s.length) return s.length;
          if (s[i] !== "=") return i - 1;
          i++;
        }
        while (end(i)) i++;
        return i < s.length ? i : -1;
      }
    }
    return -1;
  }

  /* ================================================================ fields: what does not fit the types */
  const GO = { s: "string", i: "int32", l: "int64", b: "bool", n: "float64", t: "v1.Time", y: "[]uint8", o: "object" };
  const goType = (t) =>
    t[0] === "[" ? "[]" + goType(t.slice(1)) : t[0] === "{" ? "map[string]" + goType(t.slice(1)) : GO[t] || "v1." + t;
  const jsonType = (v) =>
    Array.isArray(v) ? "array" : v === null ? "null" : typeof v === "boolean" ? "bool" : typeof v;
  const AMOUNT = /^[+-]?(\d+(\.\d*)?|\.\d+)(([KMGTPE]i)|[numkMGTPE]|([eE][+-]?\d+))?$/;
  const TABLES = {};
  /** The fields of a type: {name: {type, must}}. */
  function fieldsOf(type) {
    if (!TABLES[type] && IG.kubeTypes[type] !== undefined)
      TABLES[type] = Object.fromEntries(
        IG.kubeTypes[type]
          .split(" ")
          .filter(Boolean)
          .map((w) => {
            const [name, t] = w.split(":");
            return [name, { type: t.replace("!", ""), must: t.endsWith("!") }];
          }),
      );
    return TABLES[type];
  }
  /* out: {unknown: [paths], wrong: the first value of a wrong type}. at: the path with the numbers of lists, go: the one
   * that Go writes, with the struct that the field belongs to. */
  function decode(v, type, at, go, struct, out) {
    if (v === null || v === undefined || out.wrong) return;
    const refuse = () => {
      out.wrong = `json: cannot unmarshal ${jsonType(v)} into Go struct field ${struct}.${go} of type ${goType(type)}`;
    };
    if (type[0] === "[") {
      if (!Array.isArray(v)) return refuse();
      return v.forEach((x, i) => decode(x, type.slice(1), `${at}[${i}]`, go, struct, out));
    }
    if (type[0] === "{") {
      if (!U.isObj(v)) return refuse();
      for (const k of Object.keys(v)) decode(v[k], type.slice(1), `${at}.${k}`, go, struct, out);
      return;
    }
    const fields = fieldsOf(type);
    if (fields) {
      if (!U.isObj(v)) return refuse();
      for (const k of Object.keys(v))
        if (fields[k]) decode(v[k], fields[k].type, at ? `${at}.${k}` : k, go ? `${go}.${k}` : k, type, out);
        else out.unknown.push(at ? `${at}.${k}` : k);
      return;
    }
    if (type === "s" || type === "t" || type === "y") {
      if (typeof v !== "string") return refuse();
      if (type === "y" && notBase64(v) >= 0) out.wrong = `illegal base64 data at input byte ${notBase64(v)}`;
    } else if (type === "i" || type === "l") {
      if (!Number.isInteger(v)) {
        if (typeof v !== "number") return refuse();
        out.wrong = `json: cannot unmarshal number ${v} into Go struct field ${struct}.${go} of type ${GO[type]}`;
      }
    } else if (type === "b") {
      if (typeof v !== "boolean") return refuse();
    } else if (type === "x") {
      if (typeof v !== "string" && typeof v !== "number") return refuse();
    } else if (type === "q" && !AMOUNT.test(String(v)))
      out.wrong = /^[+-]?[0-9.]+[eEinumkKMGTP]*[-+]?[0-9]*$/.test(String(v))
        ? "unable to parse quantity's suffix"
        : "quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$'";
  }
  /** What the decoder of the API server says about an object: {unknown: [paths], wrong: "…"}. */
  function fieldProblems(obj) {
    const out = { unknown: [], wrong: "" };
    if (IG.kubeTypes[obj.kind]) decode(obj, obj.kind, "", "", obj.kind, out);
    return out;
  }

  /* ================================================================ values: what is not allowed */
  const quote = (v) =>
    typeof v === "string" ? JSON.stringify(v) : typeof v === "object" ? JSON.stringify(v) : String(v);
  const invalid = (at, v, why) => `${at}: Invalid value: ${quote(v)}: ${why}`;
  const required = (at, why) => `${at}: Required value${why ? `: ${why}` : ""}`;
  const oneOf = (at, v, list) =>
    list.includes(v)
      ? []
      : [`${at}: Unsupported value: ${quote(v)}: supported values: ${list.slice().sort().map(quote).join(", ")}`];
  const PORT = "must be between 1 and 65535, inclusive";
  const portOk = (n) => Number.isInteger(n) && n > 0 && n < 65536;
  function labelProblems(labels, at) {
    return Object.entries(labels || {}).flatMap(([k, v]) =>
      keyProblems(k)
        .map((why) => invalid(at, k, why))
        .concat(
          v.length > 63 ? [invalid(at, v, "must be no more than 63 characters")] : [],
          VALUE.test(v) ? [] : [invalid(at, v, VALUE_WHY)],
        ),
    );
  }
  /** What is wrong with the amounts of a container (resources.requests and .limits). */
  function amountProblems(r, at) {
    const own = (k) => /^(cpu|memory|ephemeral-storage|hugepages-.+)$/.test(k);
    const known = (k) => own(k) || /^(storage|pods|services|secrets|configmaps|persistentvolumeclaims)$/.test(k);
    return ["limits", "requests"].flatMap((part) =>
      Object.entries(r[part] || {}).flatMap(([k, v]) => {
        const here = `${at}.${part}[${k}]`;
        const plain = !k.includes("/");
        const why = keyProblems(k);
        if (!why.length && plain && !known(k)) why.push("must be a standard resource type or fully qualified");
        if (plain && !own(k)) why.push("must be a standard resource for containers");
        const out = why.map((w) => invalid(here, k, w));
        if (/^-/.test(String(v))) out.push(invalid(here, String(v), "must be greater than or equal to 0"));
        const most = part === "requests" && r.limits ? r.limits[k] : undefined;
        if (most !== undefined && amount(v, k) > amount(most, k))
          out.push(invalid(`${at}.requests`, String(v), `must be less than or equal to ${k} limit of ${most}`));
        return out;
      }),
    );
  }
  const amount = (q, name) => (/memory|storage/.test(name) ? U.mem(q) : U.cpu(q));
  function containerProblems(c, at, known, init) {
    const out = [];
    if (!c.name) out.push(required(`${at}.name`));
    else if (!LABEL.ok(c.name)) out.push(invalid(`${at}.name`, c.name, LABEL.why));
    else if (known.names.includes(c.name)) out.push(`${at}.name: Duplicate value: ${quote(c.name)}`);
    known.names.push(c.name);
    if (!c.image) out.push(required(`${at}.image`));
    else if (/^\s|\s$/.test(c.image))
      out.push(invalid(`${at}.image`, c.image, "must not have leading or trailing whitespace"));
    if (c.imagePullPolicy)
      out.push(...oneOf(`${at}.imagePullPolicy`, c.imagePullPolicy, ["Always", "IfNotPresent", "Never"]));
    (c.ports || []).forEach((p, i) => {
      if (!p.containerPort) out.push(required(`${at}.ports[${i}].containerPort`));
      else if (!portOk(p.containerPort)) out.push(invalid(`${at}.ports[${i}].containerPort`, p.containerPort, PORT));
      if (p.protocol) out.push(...oneOf(`${at}.ports[${i}].protocol`, p.protocol, ["SCTP", "TCP", "UDP"]));
      if (p.name && !(p.name.length < 16 && /[a-z]/.test(p.name) && LABEL.ok(p.name)))
        out.push(
          invalid(
            `${at}.ports[${i}].name`,
            p.name,
            p.name.length > 15
              ? "must be no more than 15 characters"
              : "must contain only alphanumeric characters (a-z, 0-9), and hyphens ('-')",
          ),
        );
    });
    (c.env || []).forEach((e, i) => {
      if (!e.name) out.push(required(`${at}.env[${i}].name`));
      if (e.value && e.valueFrom)
        out.push(invalid(`${at}.env[${i}].valueFrom`, "", "may not be specified when `value` is not empty"));
    });
    (c.volumeMounts || []).forEach((v, i) => {
      const here = `${at}.volumeMounts[${i}]`;
      if (!v.name) out.push(required(`${here}.name`));
      else if (!known.volumes.includes(v.name)) out.push(`${here}.name: Not found: ${quote(v.name)}`);
      if (!v.mountPath) out.push(required(`${here}.mountPath`));
      else if (c.volumeMounts.findIndex((o) => o.mountPath === v.mountPath) < i)
        out.push(invalid(`${here}.mountPath`, v.mountPath, "must be unique"));
    });
    out.push(...amountProblems(c.resources || {}, `${at}.resources`));
    for (const k of ["livenessProbe", "readinessProbe", "startupProbe"]) {
      const p = c[k];
      if (!p) continue;
      if (init && c.restartPolicy !== "Always") {
        out.push(`${at}.${k}: Forbidden: may not be set for init containers without restartPolicy=Always`);
        continue;
      }
      const how = p.httpGet || p.tcpSocket || p.grpc;
      if (!how && !p.exec) out.push(required(`${at}.${k}`, "must specify a handler type"));
      if (how && typeof how.port !== "string" && !portOk(how.port))
        out.push(
          invalid(`${at}.${k}.${p.httpGet ? "httpGet" : p.tcpSocket ? "tcpSocket" : "grpc"}.port`, how.port ?? 0, PORT),
        );
      if (p.exec && !(p.exec.command || []).length) out.push(required(`${at}.${k}.exec.command`));
      if (k !== "readinessProbe" && p.successThreshold > 1)
        out.push(invalid(`${at}.${k}.successThreshold`, p.successThreshold, "must be 1"));
    }
    return out;
  }
  /** allowed: the restart policies that this kind of object may give its pods. */
  function podProblems(s, at, allowed) {
    const out = [];
    const volumes = (s.volumes || []).map((v) => v.name);
    (s.volumes || []).forEach((v, i) => {
      if (!v.name) out.push(required(`${at}.volumes[${i}].name`));
      else if (volumes.indexOf(v.name) < i) out.push(`${at}.volumes[${i}].name: Duplicate value: ${quote(v.name)}`);
      const sources = Object.keys(v).filter((k) => k !== "name");
      if (sources.length > 1)
        out.push(`${at}.volumes[${i}].${sources[1]}: Forbidden: may not specify more than 1 volume type`);
      if (v.persistentVolumeClaim && !v.persistentVolumeClaim.claimName)
        out.push(required(`${at}.volumes[${i}].persistentVolumeClaim.claimName`));
    });
    const known = { volumes, names: [] };
    if (!Array.isArray(s.containers) || !s.containers.length) out.push(required(`${at}.containers`));
    (s.containers || []).forEach((c, i) => out.push(...containerProblems(c || {}, `${at}.containers[${i}]`, known)));
    (s.initContainers || []).forEach((c, i) =>
      out.push(...containerProblems(c || {}, `${at}.initContainers[${i}]`, known, true)),
    );
    if (allowed && s.restartPolicy && !allowed.includes(s.restartPolicy))
      out.push(...oneOf(`${at}.restartPolicy`, s.restartPolicy, allowed));
    if (s.dnsPolicy)
      out.push(
        ...oneOf(`${at}.dnsPolicy`, s.dnsPolicy, ["ClusterFirst", "ClusterFirstWithHostNet", "Default", "None"]),
      );
    return out;
  }
  const ANY = ["Always", "OnFailure", "Never"];
  /** Is a selector (matchLabels and matchExpressions) true for these labels? */
  function selects(sel, labels) {
    const l = labels || {};
    return (
      Object.entries((sel && sel.matchLabels) || {}).every(([k, v]) => l[k] === v) &&
      ((sel && sel.matchExpressions) || []).every(({ key, operator, values = [] }) =>
        operator === "Exists"
          ? key in l
          : operator === "DoesNotExist"
            ? !(key in l)
            : operator === "In"
              ? values.includes(l[key])
              : operator === "Lt"
                ? Number(l[key]) < Number(values[0])
                : operator === "Gt"
                  ? Number(l[key]) > Number(values[0])
                  : !values.includes(l[key]),
      )
    );
  }
  /** A label selector as -l takes it (app=web,tier in (a,b),!old) → {matchLabels, matchExpressions}. */
  function selectorOf(text) {
    const words = String(text).match(/[(),]|!=|==?|[<>!]|[^\s(),=!<>]+/g) || [];
    const labels = {};
    /** @type {any[]} */
    const list = [];
    const wrong = (found, expected) => {
      throw new Error(`unable to parse requirement: found '${found || ""}', expected: ${expected}`);
    };
    const name = (w, expected) => (w === undefined || /^[(),=!<>]/.test(w) ? wrong(w, expected) : w);
    for (let i = 0; i < words.length;) {
      if (words[i] === "!") {
        list.push({ key: name(words[i + 1], "identifier"), operator: "DoesNotExist" });
        i += 2;
      } else {
        const key = name(words[i++], "!, identifier, or 'end of string'");
        const op = words[i];
        if (op === undefined || op === ",") list.push({ key, operator: "Exists" });
        else if (/^(==?|!=|<|>)$/.test(op)) {
          const v = words[i + 1] === undefined || words[i + 1] === "," ? "" : name(words[i + 1], "identifier");
          i += v ? 2 : 1;
          if (op[0] === "=") labels[key] = v;
          else list.push({ key, operator: { "!=": "NotIn", "<": "Lt", ">": "Gt" }[op], values: [v] });
        } else if (/^(in|notin)$/.test(op)) {
          if (words[i + 1] !== "(") wrong(words[i + 1], "'('");
          const close = words.findIndex((w, n) => n > i && w === ")");
          if (close < 0) wrong("", "',', or ')'");
          list.push({
            key,
            operator: op === "in" ? "In" : "NotIn",
            values: words.slice(i + 2, close).filter((w) => w !== ","),
          });
          i = close + 1;
        } else wrong(op, "in, notin, =, ==, !=, gt, lt");
      }
      if (words[i] === undefined) break;
      if (words[i] !== ",") wrong(words[i], "',' or 'end of string'");
      if (words[++i] === undefined) wrong("", "identifier after ','");
    }
    return Object.assign(
      Object.keys(labels).length ? { matchLabels: labels } : {},
      list.length ? { matchExpressions: list } : {},
    );
  }
  const emptySelector = (sel) =>
    !sel || !(Object.keys(sel.matchLabels || {}).length || (sel.matchExpressions || []).length);
  function templateProblems(s, at, allowed) {
    const t = s.template || {};
    const labels = (t.metadata || {}).labels || {};
    const out = labelProblems(labels, `${at}.template.metadata.labels`);
    if (!s.template) return [required(`${at}.template`)];
    return out.concat(podProblems(t.spec || {}, `${at}.template.spec`, allowed));
  }
  function keptProblems(o) {
    const s = o.spec || {};
    const out = [];
    const labels = ((s.template || {}).metadata || {}).labels || {};
    if (emptySelector(s.selector)) {
      out.push(
        s.selector
          ? invalid("spec.selector", s.selector, "empty selector is invalid for " + o.kind.toLowerCase())
          : required("spec.selector"),
      );
    }
    if (s.template && (emptySelector(s.selector) || !selects(s.selector, labels)))
      out.push(invalid("spec.template.metadata.labels", labels, "`selector` does not match template `labels`"));
    if (s.replicas < 0) out.push(invalid("spec.replicas", s.replicas, "must be greater than or equal to 0"));
    return out.concat(templateProblems(s, "spec", ["Always"]));
  }
  function jobProblems(s, at) {
    const out = [];
    const { spec = {} } = s.template || {};
    if (!spec.restartPolicy || spec.restartPolicy === "Always")
      out.push(
        spec.restartPolicy
          ? oneOf(`${at}.template.spec.restartPolicy`, "Always", ["OnFailure", "Never"])[0].replace(
              /supported values.*/,
              'supported values: "OnFailure", "Never"',
            )
          : required(`${at}.template.spec.restartPolicy`, 'valid values: "OnFailure", "Never"'),
      );
    for (const k of ["parallelism", "completions", "backoffLimit", "activeDeadlineSeconds", "ttlSecondsAfterFinished"])
      if (s[k] < 0) out.push(invalid(`${at}.${k}`, s[k], "must be greater than or equal to 0"));
    if (s.completionMode === "Indexed" && s.completions === undefined)
      out.push(required(`${at}.completions`, "when completion mode is Indexed"));
    return out.concat(templateProblems(Object.assign({}, s, { template: s.template }), at, null));
  }
  function serviceProblems(o, cl) {
    const s = o.spec || {};
    const out = [];
    const types = ["ClusterIP", "ExternalName", "LoadBalancer", "NodePort"];
    if (s.type) out.push(...oneOf("spec.type", s.type, types));
    if (s.type === "ExternalName") {
      if (!s.externalName) out.push(required("spec.externalName", ""));
      return out;
    }
    const ports = s.ports || [];
    if (!ports.length && s.clusterIP !== "None") out.push(required("spec.ports"));
    if (s.clusterIP === "None" && s.type && s.type !== "ClusterIP")
      out.push(invalid("spec.clusterIPs[0]", "None", `may not be set to 'None' for ${s.type} services`));
    ports.forEach((p, i) => {
      const at = `spec.ports[${i}]`;
      if (ports.length > 1 && !p.name) out.push(required(`${at}.name`));
      else if (p.name && ports.findIndex((q) => q.name === p.name) < i)
        out.push(`${at}.name: Duplicate value: ${quote(p.name)}`);
      if (!portOk(p.port)) out.push(invalid(`${at}.port`, p.port ?? 0, PORT));
      const to = p.targetPort || p.port || 0; // without one it is the port of the Service
      if (typeof to === "number" && !portOk(to)) out.push(invalid(`${at}.targetPort`, to, PORT));
      if (p.protocol) out.push(...oneOf(`${at}.protocol`, p.protocol, ["SCTP", "TCP", "UDP"]));
      if (!p.nodePort) return;
      if (!/^(NodePort|LoadBalancer)$/.test(s.type || ""))
        out.push(`${at}.nodePort: Forbidden: may not be used when \`type\` is 'ClusterIP'`);
      else if (p.nodePort < 30000 || p.nodePort > 32767)
        out.push(
          invalid(
            `${at}.nodePort`,
            p.nodePort,
            "provided port is not in the valid range. The range of valid ports is 30000-32767",
          ),
        );
      else if (
        cl
          .list("Service")
          .some(
            (x) =>
              (x.metadata.name !== o.metadata.name || x.metadata.namespace !== o.metadata.namespace) &&
              (x.spec.ports || []).some((q) => q.nodePort === p.nodePort),
          )
      )
        out.push(invalid(`${at}.nodePort`, p.nodePort, "provided port is already allocated"));
    });
    return out;
  }
  function ingressProblems(s) {
    const out = [];
    const backend = (b, at) => {
      if (!b || !(b.service || b.resource)) out.push(required(at, "port name or number is required"));
      else if (b.service) {
        if (!b.service.name) out.push(required(`${at}.service.name`));
        const { port } = b.service;
        if (!port || !(port.name || port.number)) out.push(required(at, "port name or number is required"));
      }
    };
    if (!s.defaultBackend && !(s.rules || []).length)
      out.push(invalid("spec", s, "either `defaultBackend` or `rules` must be specified"));
    if (s.defaultBackend) backend(s.defaultBackend, "spec.defaultBackend");
    (s.rules || []).forEach((r, i) => {
      const at = `spec.rules[${i}]`;
      if (r.host && !DOTS.ok(r.host.replace(/^\*\./, "")))
        out.push(
          invalid(
            `${at}.host`,
            r.host,
            r.host.startsWith("*")
              ? "a wildcard DNS-1123 subdomain must start with '*.', followed by a valid DNS subdomain, which must consist of lower case alphanumeric characters, '-' or '.' and end with an alphanumeric character (e.g. '*.example.com', regex used for validation is '\\*\\.[a-z0-9]([-a-z0-9]*[a-z0-9])?(\\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*')"
              : DOTS.why,
          ),
        );
      if (r.http && !(r.http.paths || []).length) out.push(required(`${at}.http.paths`));
      ((r.http && r.http.paths) || []).forEach((p, j) => {
        const here = `${at}.http.paths[${j}]`;
        if (!p.pathType) out.push(required(`${here}.pathType`, "pathType must be specified"));
        else {
          out.push(...oneOf(`${here}.pathType`, p.pathType, ["Exact", "ImplementationSpecific", "Prefix"]));
          if (p.pathType !== "ImplementationSpecific" && !/^\//.test(p.path || ""))
            out.push(invalid(`${here}.path`, p.path || "", "must be an absolute path"));
        }
        backend(p.backend, `${here}.backend`);
      });
    });
    return out;
  }
  const MODES = ["ReadOnlyMany", "ReadWriteMany", "ReadWriteOnce", "ReadWriteOncePod"];
  function claimProblems(s, at) {
    const out = [];
    if (!(s.accessModes || []).length) out.push(required(`${at}.accessModes`, "at least 1 access mode is required"));
    for (const m of s.accessModes || []) out.push(...oneOf(`${at}.accessModes`, m, MODES));
    if (!((s.resources || {}).requests || {}).storage) out.push(required(`${at}.resources[storage]`));
    return out;
  }
  function volumeProblems(s) {
    const out = [];
    if (!(s.accessModes || []).length) out.push(required("spec.accessModes"));
    for (const m of s.accessModes || []) out.push(...oneOf("spec.accessModes", m, MODES));
    if (!(s.capacity || {}).storage) out.push(required("spec.capacity"));
    const PLAIN =
      /^(accessModes|capacity|claimRef|mountOptions|nodeAffinity|persistentVolumeReclaimPolicy|storageClassName|volumeMode|volumeAttributesClassName)$/;
    if (!Object.keys(s).some((k) => !PLAIN.test(k))) out.push(required("spec", "must specify a volume type"));
    if (s.local && !s.nodeAffinity) out.push(required("spec.nodeAffinity", "Local volume requires node affinity"));
    if (s.persistentVolumeReclaimPolicy)
      out.push(
        ...oneOf("spec.persistentVolumeReclaimPolicy", s.persistentVolumeReclaimPolicy, [
          "Delete",
          "Recycle",
          "Retain",
        ]),
      );
    return out;
  }
  const FIELD = (at, [lo, hi]) => ({ at, lo, hi });
  const CRON = [
    FIELD("minute", [0, 59]),
    FIELD("hour", [0, 23]),
    FIELD("dom", [1, 31]),
    FIELD("month", [1, 12]),
    FIELD("dow", [0, 6]),
  ];
  const CRON_NAMES = {
    month: "jan feb mar apr may jun jul aug sep oct nov dec".split(" "),
    dow: "sun mon tue wed thu fri sat".split(" "),
  };
  const SHORTHAND = {
    "@yearly": "0 0 1 1 *",
    "@annually": "0 0 1 1 *",
    "@monthly": "0 0 1 * *",
    "@weekly": "0 0 * * 0",
    "@daily": "0 0 * * *",
    "@midnight": "0 0 * * *",
    "@hourly": "0 * * * *",
  };
  /** A schedule: {sets: [minutes, hours, days, months, weekdays], anyDay, anyWeekday, every (ms)}, or {error}. */
  function cron(text) {
    const [, every] = /^@every (\S+)$/.exec(text) || [];
    if (every) return { every: IG.dockerfile.duration(every) };
    if (text[0] === "@" && !SHORTHAND[text]) return { error: `unrecognized descriptor: ${text}` };
    const parts = (SHORTHAND[text] || text).trim().split(/\s+/).filter(Boolean);
    if (parts.length !== 5) return { error: `expected exactly 5 fields, found ${parts.length}: [${parts.join(" ")}]` };
    const sets = [];
    for (const [i, { at, lo, hi }] of CRON.entries()) {
      const set = new Set();
      const number = (w) => {
        const named = (CRON_NAMES[at] || []).indexOf(w.toLowerCase());
        if (named >= 0) return named + (at === "month" ? 1 : 0);
        return /^\d+$/.test(w) ? Number(w) : NaN;
      };
      for (const word of parts[i].split(",")) {
        const [range, by, more] = word.split("/");
        const step = by === undefined ? 1 : Number(by);
        const [a, b, c] = range.split("-");
        if (more !== undefined) return { error: `too many slashes: ${word}` };
        if (c !== undefined) return { error: `too many hyphens: ${word}` };
        let from = number(a);
        let to = b === undefined ? (by === undefined ? from : hi) : number(b);
        if (range === "*" || range === "?") [from, to] = [lo, hi];
        const bad = [a, b].find((w) => w !== undefined && !/^[*?]$/.test(w) && Number.isNaN(number(w)));
        if (bad !== undefined)
          return { error: `failed to parse int from ${bad}: strconv.Atoi: parsing "${bad}": invalid syntax` };
        if (from < lo) return { error: `beginning of range (${from}) below minimum (${lo}): ${word}` };
        if (to > hi) return { error: `end of range (${to}) above maximum (${hi}): ${word}` };
        if (from > to) return { error: `beginning of range (${from}) beyond end of range (${to}): ${word}` };
        if (!(step > 0)) return { error: `step of range should be a positive number: ${word}` };
        for (let n = from; n <= to; n += step) set.add(n);
      }
      sets.push(set);
    }
    return { sets, anyDay: /^[*?]/.test(parts[2]), anyWeekday: /^[*?]/.test(parts[4]) };
  }
  const SCHEDULES = {};
  /** The next time after `from` (ms) that a schedule names, in a time zone; null when there is none within five years. */
  function nextTime(text, from, zone) {
    const c = SCHEDULES[text] || (SCHEDULES[text] = cron(text));
    if (c.error) return null;
    if (c.every) return from + c.every;
    const shift = (t) => (zone ? IG.zone(zone, t).off * 60e3 : 0);
    const [minutes, hours, days, months, weekdays] = c.sets;
    let t = Math.floor(from / 60e3) * 60e3 + 60e3;
    for (const end = from + 5 * 366 * 86400e3; t < end;) {
      const d = new Date(t + shift(t));
      const day = days.has(d.getUTCDate());
      const weekday = weekdays.has(d.getUTCDay());
      const today = months.has(d.getUTCMonth() + 1) && (c.anyDay || c.anyWeekday ? day && weekday : day || weekday);
      if (!today) t += (24 * 60 - (d.getUTCHours() * 60 + d.getUTCMinutes())) * 60e3;
      else if (!hours.has(d.getUTCHours())) t += (60 - d.getUTCMinutes()) * 60e3;
      else if (!minutes.has(d.getUTCMinutes())) t += 60e3;
      else return t;
    }
    return null;
  }

  const count = (v) => (/^\d+%$/.test(String(v)) ? 1 : Number(v));
  const RULES = {
    Pod: (o) => podProblems(o.spec || {}, "spec", ANY),
    Deployment(o) {
      const out = keptProblems(o);
      const { strategy: st } = o.spec || {};
      if (st && st.type) out.push(...oneOf("spec.strategy.type", st.type, ["Recreate", "RollingUpdate"]));
      if (st && st.type === "Recreate" && st.rollingUpdate)
        out.push("spec.strategy.rollingUpdate: Forbidden: may not be specified when strategy `type` is 'Recreate'");
      const ru = (st && st.rollingUpdate) || {};
      if (count(ru.maxSurge) === 0 && count(ru.maxUnavailable) === 0)
        out.push(
          invalid("spec.strategy.rollingUpdate.maxUnavailable", ru.maxUnavailable, "may not be 0 when `maxSurge` is 0"),
        );
      return out;
    },
    ReplicaSet: keptProblems,
    StatefulSet(o) {
      const claims = (o.spec || {}).volumeClaimTemplates || [];
      const volumes = claims.map((c) => ({ name: (c.metadata || {}).name, emptyDir: {} }));
      const spec = U.clone(o.spec || {});
      if (spec.template && spec.template.spec)
        spec.template.spec.volumes = (spec.template.spec.volumes || []).concat(volumes);
      return keptProblems(Object.assign({}, o, { spec })).concat(
        claims.flatMap((c, i) => claimProblems(c.spec || {}, `spec.volumeClaimTemplates[${i}].spec`)),
      );
    },
    DaemonSet: keptProblems,
    Job: (o) => jobProblems(o.spec || {}, "spec"),
    CronJob(o) {
      const s = o.spec || {};
      const out = [];
      if (o.metadata.name.length > 52)
        out.push(invalid("metadata.name", o.metadata.name, "must be no more than 52 characters"));
      if (!s.schedule) out.push(required("spec.schedule"));
      else {
        const { error } = cron(s.schedule);
        if (error) out.push(invalid("spec.schedule", s.schedule, error));
        if (/^(CRON_)?TZ=/.test(s.schedule))
          out.push(
            invalid("spec.schedule", s.schedule, "cannot use TZ or CRON_TZ in schedule, use timeZone field instead"),
          );
      }
      if (s.timeZone && !IG.zoneNames().includes(s.timeZone))
        out.push(invalid("spec.timeZone", s.timeZone, `unknown time zone ${s.timeZone}`));
      if (s.concurrencyPolicy)
        out.push(...oneOf("spec.concurrencyPolicy", s.concurrencyPolicy, ["Allow", "Forbid", "Replace"]));
      return out.concat(jobProblems((s.jobTemplate || {}).spec || {}, "spec.jobTemplate.spec"));
    },
    Service: serviceProblems,
    Ingress: (o) => ingressProblems(o.spec || {}),
    PersistentVolumeClaim: (o) => claimProblems(o.spec || {}, "spec"),
    PersistentVolume: (o) => volumeProblems(o.spec || {}),
    HorizontalPodAutoscaler(o) {
      const s = o.spec || {};
      const out = [];
      if (!s.scaleTargetRef || !s.scaleTargetRef.kind) out.push(required("spec.scaleTargetRef.kind"));
      if (!s.scaleTargetRef || !s.scaleTargetRef.name) out.push(required("spec.scaleTargetRef.name"));
      if (s.minReplicas < 1) out.push(invalid("spec.minReplicas", s.minReplicas, "must be greater than or equal to 1"));
      if (!(s.maxReplicas > 0)) out.push(invalid("spec.maxReplicas", s.maxReplicas ?? 0, "must be greater than 0"));
      if (s.maxReplicas < s.minReplicas)
        out.push(invalid("spec.maxReplicas", s.maxReplicas, "must be greater than or equal to `minReplicas`"));
      return out;
    },
    PodDisruptionBudget(o) {
      const s = o.spec || {};
      return s.minAvailable !== undefined && s.maxUnavailable !== undefined
        ? [invalid("spec", s, "minAvailable and maxUnavailable cannot be both set")]
        : [];
    },
    Role(o) {
      return (o.rules || []).flatMap((r, i) => {
        const at = `rules[${i}]`;
        const out = (r.verbs || []).length ? [] : [required(`${at}.verbs`, "verbs must contain at least one value")];
        if (r.nonResourceURLs && r.nonResourceURLs.length) return out;
        if (!(r.apiGroups || []).length)
          out.push(required(`${at}.apiGroups`, "resource rules must supply at least one api group"));
        if (!(r.resources || []).length)
          out.push(required(`${at}.resources`, "resource rules must supply at least one resource"));
        return out;
      });
    },
    RoleBinding(o) {
      const r = o.roleRef || {};
      const out = [];
      if (!r.name) out.push(required("roleRef.name"));
      if (r.kind) out.push(...oneOf("roleRef.kind", r.kind, ["ClusterRole", "Role"]));
      (o.subjects || []).forEach((s, i) => {
        if (!s.name) out.push(required(`subjects[${i}].name`));
        out.push(...oneOf(`subjects[${i}].kind`, s.kind, ["Group", "ServiceAccount", "User"]));
        if (s.kind === "ServiceAccount" && !s.namespace && o.kind === "ClusterRoleBinding")
          out.push(required(`subjects[${i}].namespace`));
      });
      return out;
    },
    PriorityClass: (o) =>
      o.value > 1e9 ? [`value: Forbidden: maximum allowed value of a user defined priority is 1000000000`] : [],
    Route: (o) => (o.spec && o.spec.to && o.spec.to.name ? [] : [required("spec.to.name")]),
  };
  RULES.ClusterRole = RULES.Role;
  RULES.ClusterRoleBinding = RULES.RoleBinding;

  /** What may not be changed later: a problem for a new object in place of an old one. */
  function frozenProblems(old, o) {
    const same = (a, b) => U.stable(a === undefined ? null : a) === U.stable(b === undefined ? null : b);
    const was = old.spec || {};
    const now = o.spec || {};
    const frozen = (k) => (same(was[k], now[k]) ? [] : [invalid(`spec.${k}`, now[k], "field is immutable")]);
    switch (o.kind) {
      case "Deployment":
      case "ReplicaSet":
      case "DaemonSet":
        return frozen("selector");
      case "Job":
        return ["completions", "selector", "template", "completionMode"].flatMap(frozen);
      case "StatefulSet": {
        const free =
          /^(replicas|ordinals|template|updateStrategy|revisionHistoryLimit|persistentVolumeClaimRetentionPolicy|minReadySeconds)$/;
        const keys = new Set([...Object.keys(was), ...Object.keys(now)].filter((k) => !free.test(k)));
        return [...keys].some((k) => !same(was[k], now[k]))
          ? [
              "spec: Forbidden: updates to statefulset spec for fields other than 'replicas', 'ordinals', 'template', 'updateStrategy', 'revisionHistoryLimit', 'persistentVolumeClaimRetentionPolicy' and 'minReadySeconds' are forbidden",
            ]
          : [];
      }
      case "Service":
        return was.clusterIP && now.clusterIP && was.clusterIP !== now.clusterIP && was.type !== "ExternalName"
          ? [invalid("spec.clusterIPs[0]", [now.clusterIP], "may not change once set")]
          : [];
      case "PersistentVolumeClaim": {
        const rest = (s) => Object.assign({}, s, { resources: undefined, volumeName: undefined });
        const size = (s) => U.mem(((s.resources || {}).requests || {}).storage);
        if (!same(rest(was), rest(now)))
          return [
            "spec: Forbidden: spec is immutable after creation except resources.requests and volumeAttributesClassName for bound claims",
          ];
        return size(now) < size(was)
          ? ["spec.resources.requests.storage: Forbidden: field can not be less than status.capacity"]
          : [];
      }
      case "ConfigMap":
      case "Secret":
        return old.immutable && !same(old.data, o.data)
          ? ["data: Forbidden: field is immutable when `immutable` is set"]
          : [];
      case "RoleBinding":
      case "ClusterRoleBinding":
        return same(old.roleRef, o.roleRef) ? [] : [invalid("roleRef", o.roleRef, "cannot change roleRef")];
      default:
        return [];
    }
  }
  /** Everything that the API server refuses in an object. */
  function problems(o, cl, old) {
    const md = o.metadata;
    const out = [];
    const why = nameProblem(o.kind, md.name);
    if (why) out.push(invalid("metadata.name", md.name, why));
    // a namespace gets its name as a label too
    const own = o.kind === "Namespace" ? { "kubernetes.io/metadata.name": md.name } : {};
    out.push(...labelProblems(Object.assign(own, md.labels), "metadata.labels"));
    for (const k of Object.keys(md.annotations || {}))
      out.push(...keyProblems(k.toLowerCase()).map((w) => invalid("metadata.annotations", k, w)));
    if (RULES[o.kind]) out.push(...RULES[o.kind](o, cl));
    if (!old) return out;
    let whole = U.clone(o);
    try {
      fill(whole);
    } catch (e) {
      whole = o; // something that it needs is missing: that has been said already
    }
    return out.concat(frozenProblems(old, whole));
  }

  /* ================================================================ what is filled in */
  const set = (o, more) => {
    for (const [k, v] of Object.entries(more)) if (o[k] === undefined || o[k] === null) o[k] = v;
    return o;
  };
  function fillContainer(c) {
    const { tag, digest } = IG.images.parse(c.image);
    set(c, {
      imagePullPolicy: tag === "latest" && !digest ? "Always" : "IfNotPresent",
      resources: {},
      terminationMessagePath: "/dev/termination-log",
      terminationMessagePolicy: "File",
    });
    for (const p of c.ports || []) set(p, { protocol: "TCP" });
    for (const e of c.env || [])
      if (e.valueFrom && e.valueFrom.fieldRef) set(e.valueFrom.fieldRef, { apiVersion: "v1" });
    for (const k of ["livenessProbe", "readinessProbe", "startupProbe"]) {
      if (!c[k]) continue;
      set(c[k], { failureThreshold: 3, periodSeconds: 10, successThreshold: 1, timeoutSeconds: 1 });
      if (c[k].httpGet) set(c[k].httpGet, { path: "/", scheme: "HTTP" });
    }
  }
  /** A limit without a request asks for as much: in a pod, not in a template of one. */
  function asked(s) {
    for (const { resources: r } of (s.containers || []).concat(s.initContainers || []))
      if (r && r.limits) r.requests = Object.assign({}, r.limits, r.requests);
    return s;
  }
  function fillPod(s) {
    for (const c of (s.containers || []).concat(s.initContainers || [], s.ephemeralContainers || [])) fillContainer(c);
    for (const v of s.volumes || []) {
      if (v.configMap) set(v.configMap, { defaultMode: 420 });
      if (v.secret) set(v.secret, { defaultMode: 420 });
      if (v.projected) set(v.projected, { defaultMode: 420 });
      if (v.downwardAPI) set(v.downwardAPI, { defaultMode: 420 });
      if (v.hostPath) set(v.hostPath, { type: "" });
      if (Object.keys(v).length < 2) v.emptyDir = {}; // only a name
    }
    if (s.serviceAccountName) s.serviceAccount = s.serviceAccountName;
    return set(s, {
      dnsPolicy: "ClusterFirst",
      restartPolicy: "Always",
      schedulerName: "default-scheduler",
      securityContext: {},
      terminationGracePeriodSeconds: 30,
    });
  }
  const ROLLING = () => ({ rollingUpdate: { maxSurge: "25%", maxUnavailable: "25%" }, type: "RollingUpdate" });
  function fillJob(s) {
    fillPod(s.template.spec);
    set(s, {
      backoffLimit: 6,
      completionMode: "NonIndexed",
      podReplacementPolicy: "TerminatingOrFailed",
      suspend: false,
    });
    if (s.parallelism === undefined && s.completions === undefined) s.completions = 1;
    return set(s, { parallelism: 1 });
  }
  const FILL = {
    Deployment(o) {
      const s = o.spec;
      set(s, { progressDeadlineSeconds: 600, replicas: 1, revisionHistoryLimit: 10, strategy: ROLLING() });
      set(s.strategy, { type: "RollingUpdate" });
      if (s.strategy.type === "RollingUpdate")
        s.strategy.rollingUpdate = set(s.strategy.rollingUpdate || {}, ROLLING().rollingUpdate);
      fillPod(s.template.spec);
    },
    ReplicaSet(o) {
      set(o.spec, { replicas: 1 });
      fillPod(o.spec.template.spec);
    },
    DaemonSet(o) {
      set(o.spec, { revisionHistoryLimit: 10, updateStrategy: { type: "RollingUpdate" } });
      if (o.spec.updateStrategy.type === "RollingUpdate")
        o.spec.updateStrategy.rollingUpdate = set(o.spec.updateStrategy.rollingUpdate || {}, {
          maxSurge: 0,
          maxUnavailable: 1,
        });
      fillPod(o.spec.template.spec);
    },
    StatefulSet(o) {
      set(o.spec, {
        persistentVolumeClaimRetentionPolicy: { whenDeleted: "Retain", whenScaled: "Retain" },
        podManagementPolicy: "OrderedReady",
        replicas: 1,
        revisionHistoryLimit: 10,
        serviceName: "",
        updateStrategy: { type: "RollingUpdate" },
      });
      if (o.spec.updateStrategy.type === "RollingUpdate")
        o.spec.updateStrategy.rollingUpdate = set(o.spec.updateStrategy.rollingUpdate || {}, {
          maxUnavailable: 1,
          partition: 0,
        });
      fillPod(o.spec.template.spec);
      for (const c of o.spec.volumeClaimTemplates || []) {
        set(c, { apiVersion: "v1", kind: "PersistentVolumeClaim" });
        set(c.spec, { volumeMode: "Filesystem" });
        c.status = { phase: "Pending" };
      }
    },
    Job: (o) => fillJob(o.spec),
    CronJob(o) {
      set(o.spec, {
        concurrencyPolicy: "Allow",
        failedJobsHistoryLimit: 1,
        successfulJobsHistoryLimit: 3,
        suspend: false,
      });
      const { spec } = o.spec.jobTemplate;
      fillPod(spec.template.spec);
    },
    Service(o) {
      const s = o.spec;
      set(s, { sessionAffinity: "None", type: "ClusterIP" });
      if (s.type === "ExternalName") return;
      set(s, { internalTrafficPolicy: "Cluster" });
      if (s.type !== "ClusterIP") set(s, { externalTrafficPolicy: "Cluster" });
      if (s.type === "LoadBalancer") set(s, { allocateLoadBalancerNodePorts: true });
    },
    PersistentVolumeClaim: (o) => void set(o.spec, { volumeMode: "Filesystem" }),
    PersistentVolume(o) {
      set(o.spec, { persistentVolumeReclaimPolicy: "Retain", volumeMode: "Filesystem" });
      if (o.spec.hostPath) set(o.spec.hostPath, { type: "" });
    },
    StorageClass: (o) => void set(o, { reclaimPolicy: "Delete", volumeBindingMode: "Immediate" }),
    HorizontalPodAutoscaler(o) {
      set(o.spec, {
        minReplicas: 1,
        metrics: [
          { resource: { name: "cpu", target: { averageUtilization: 80, type: "Utilization" } }, type: "Resource" },
        ],
      });
    },
    NetworkPolicy(o) {
      set(o.spec, { podSelector: {} });
      set(o.spec, { policyTypes: ["Ingress"].concat(o.spec.egress ? ["Egress"] : []) });
      for (const r of (o.spec.ingress || []).concat(o.spec.egress || []))
        for (const p of r.ports || []) set(p, { protocol: "TCP" });
    },
    RoleBinding(o) {
      set(o.roleRef, { apiGroup: "rbac.authorization.k8s.io" });
      for (const s of o.subjects || [])
        if (s.kind !== "ServiceAccount") set(s, { apiGroup: "rbac.authorization.k8s.io" });
        else if (o.kind === "RoleBinding") set(s, { namespace: o.metadata.namespace });
    },
    LimitRange(o) {
      for (const l of o.spec.limits || []) {
        // the most that is allowed stands for the default, and the default for what is asked for
        if (l.type !== "Container") continue;
        if (l.max) l.default = Object.assign({}, l.max, l.default);
        if (l.default || l.min) l.defaultRequest = Object.assign({}, l.min, l.default, l.defaultRequest);
      }
    },
    PriorityClass: (o) => void set(o, { preemptionPolicy: "PreemptLowerPriority" }),
    Secret(o) {
      if (o.stringData) {
        o.data = Object.assign({}, o.data);
        for (const [k, v] of Object.entries(o.stringData)) o.data[k] = U.b64(String(v));
        delete o.stringData;
      }
      set(o, { type: "Opaque" });
    },
    Pod: (o) => void asked(fillPod(o.spec)),
  };
  FILL.ClusterRoleBinding = FILL.RoleBinding;
  /** The status of an object that has none, as Go writes it. */
  const BLANK = {
    Pod: {},
    Deployment: {},
    Job: {},
    CronJob: {},
    Namespace: {},
    ResourceQuota: {},
    PersistentVolume: {},
    PersistentVolumeClaim: {},
    ReplicaSet: { replicas: 0 },
    ReplicationController: { replicas: 0 },
    StatefulSet: { availableReplicas: 0, replicas: 0 },
    DaemonSet: { currentNumberScheduled: 0, desiredNumberScheduled: 0, numberMisscheduled: 0, numberReady: 0 },
    HorizontalPodAutoscaler: { currentMetrics: null, desiredReplicas: 0 },
    PodDisruptionBudget: { currentHealthy: 0, desiredHealthy: 0, disruptionsAllowed: 0, expectedPods: 0 },
    Service: { loadBalancer: {} },
    Ingress: { loadBalancer: {} },
  };
  /** An object as kubectl writes it after it has read it into a struct of Go: some fields stand there although they are
   * empty. */
  function typed(from) {
    const o = U.clone(from);
    const pod = (s) => {
      for (const c of ((s || {}).containers || []).concat((s || {}).initContainers || []))
        c.resources = c.resources || {};
    };
    const template = (s) => {
      if (!s || !s.template) return;
      s.template.metadata = s.template.metadata || {};
      pod(s.template.spec);
    };
    const s = (o.spec = o.spec || {});
    if (o.kind === "Pod") pod(s);
    else if (o.kind === "CronJob" && s.jobTemplate) {
      s.jobTemplate.metadata = s.jobTemplate.metadata || {};
      template(s.jobTemplate.spec);
    } else template(s);
    if (o.kind === "Deployment") s.strategy = s.strategy || {};
    if (/^(StatefulSet|DaemonSet)$/.test(o.kind)) s.updateStrategy = s.updateStrategy || {};
    if (o.kind === "StatefulSet") {
      s.serviceName = s.serviceName || "";
      for (const c of s.volumeClaimTemplates || []) {
        c.spec = Object.assign({ resources: {} }, c.spec);
        c.status = c.status || {};
      }
    }
    if (BLANK[o.kind]) o.status = Object.assign({}, BLANK[o.kind], o.status);
    return o;
  }
  /** What the API server adds to an object that somebody sends. */
  function fill(o) {
    if (o.spec === undefined && (fieldsOf(o.kind) || {}).spec) o.spec = {};
    if (FILL[o.kind]) FILL[o.kind](o);
    return o;
  }
  /** An amount as the API server writes it: 0.5 → 500m, 1000m → 1, 1024Mi → 1Gi. */
  function amountOf(q) {
    const [, sign = "", n, unit = ""] = /^([+-]?)([\d.]+)(.*)$/.exec(String(q).trim()) || [null, "", "0"];
    const big = ["Ki", "Mi", "Gi", "Ti", "Pi", "Ei"].indexOf(unit);
    const minus = sign === "-" ? "-" : "";
    if (big >= 0) {
      let v = Number(n) * 1024 ** (big + 1);
      let i = -1;
      while (v && v % 1024 === 0 && i < 5) {
        v /= 1024;
        i++;
      }
      return v ? minus + Math.ceil(v) + (i < 0 ? "" : ["Ki", "Mi", "Gi", "Ti", "Pi", "Ei"][i]) : "0";
    }
    if (/^[eE]/.test(unit)) return minus + String(Number(n + unit));
    const UNITS = ["n", "u", "m", "", "k", "M", "G", "T", "P", "E"];
    let i = UNITS.indexOf(unit);
    let v = Number(n);
    while (v % 1 && i > 0) {
      v = Math.round(v * 1e9) / 1e6;
      i--;
    }
    while (v && v % 1000 === 0 && i < 9) {
      v /= 1000;
      i++;
    }
    return v ? minus + Math.ceil(v) + UNITS[i] : "0";
  }
  /** An object with its values as the API server writes them, without the empty ones. keep: also fields that nobody
   * knows. */
  function canonical(o, keep = true) {
    const walk = (v, type) => {
      if (type[0] === "[") return Array.isArray(v) ? v.map((x) => walk(x, type.slice(1))) : v;
      if (type[0] === "{")
        return U.isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, type.slice(1))])) : v;
      if (type === "q") return amountOf(v);
      const fields = fieldsOf(type);
      if (!fields || !U.isObj(v)) return v;
      const out = {};
      for (const [k, x] of Object.entries(v))
        if (x !== null && x !== undefined && (fields[k] || keep)) out[k] = fields[k] ? walk(x, fields[k].type) : x;
      return out;
    };
    return IG.kubeTypes[o.kind] === undefined ? o : walk(o, o.kind);
  }
  /** An object without the fields that the API server does not know (--validate=ignore). */
  const known = (o) => canonical(o, false);
  /** An older version of a kind, as the API server turns it into the one that it keeps. */
  function upgraded(o) {
    if (o.kind !== "HorizontalPodAutoscaler" || o.apiVersion !== "autoscaling/v1") return o;
    const { targetCPUUtilizationPercentage: cpu, ...spec } = o.spec || {};
    if (cpu !== undefined)
      spec.metrics = [
        { resource: { name: "cpu", target: { averageUtilization: cpu, type: "Utilization" } }, type: "Resource" },
      ];
    return Object.assign({}, o, { apiVersion: "autoscaling/v2", spec });
  }

  IG.kinds = {
    KINDS,
    LIST,
    PLURALS,
    /** The plural that a word means (po → pods), or undefined. */
    plural: (word) => WORDS[String(word).toLowerCase()],
    words: Object.keys(WORDS),
    fieldsOf,
    fieldProblems,
    nameProblem,
    keyProblem,
    VALUE,
    VALUE_WHY,
    problems,
    fill,
    fillPod,
    asked,
    typed,
    BLANK,
    canonical,
    known,
    upgraded,
    selects,
    selectorOf,
    amountOf,
    cron,
    nextTime,
    AMOUNT,
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
