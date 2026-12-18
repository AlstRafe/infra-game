/* The lab's monitoring: a Prometheus that scrapes every host (node exporter), the clusters
 * (kube-state-metrics), Docker and the HTTP requests of the mission, answers its HTTP API at
 * http://prometheus:9090 (PromQL subset) and evaluates a few alert rules. The state of the world
 * only changes when a command runs, so a sample is taken after each command (World.reconcile) and the
 * values in between are read as a 15 s scrape of that state. DOM-free; the dashboard is js/ui/observe.js. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const SCRAPE = 15e3; // scrape_interval
  const BACK = 30 * 60e3; // history made up at the start (the state the mission began in)
  const KEEP = 600;
  const HOSTS = ["prometheus", "prometheus.lab.local"];

  /* -------------------------------------------------------------- collecting */
  const key = (labels) =>
    Object.keys(labels)
      .sort()
      .map((k) => `${k}=${JSON.stringify(labels[k])}`)
      .join(",");

  function collect(w, http) {
    const out = [];
    const add = (name, labels, value) => out.push({ labels: Object.assign({ __name__: name }, labels), value });
    add("up", { job: "prometheus", instance: "localhost:9090" }, 1);
    const nodeHosts = new Set(Object.values(w.clusters).flatMap((c) => c.nodes.map((n) => n.host).filter(Boolean)));
    for (const h of Object.values(w.hosts)) {
      if (nodeHosts.has(h.name)) continue;
      const L = { job: "node", instance: `${h.name}:9100` };
      add("up", L, 1);
      // the processes once for both the load (as Host.loadavg) and the memory (as free)
      const procs = h.processes();
      const load = 0.08 + procs.reduce((n, p) => n + (p.cpu || 0), 0) / 100;
      add("node_load1", L, round(load, 2));
      const size = h.diskGiB * 1024 ** 3;
      const used = Math.min(size, h.diskUsedBytes());
      const fs = Object.assign({ mountpoint: "/", device: "/dev/sda1", fstype: "ext4" }, L);
      add("node_filesystem_size_bytes", fs, size);
      add("node_filesystem_avail_bytes", fs, Math.max(0, Math.round(size - used)));
      if (IG.memInfo) {
        const m = IG.memInfo(h, procs);
        add("node_memory_MemTotal_bytes", L, m.total * 1024);
        add("node_memory_MemAvailable_bytes", L, m.avail * 1024);
      }
      for (const s of Object.keys(h.services).sort()) {
        const st = h.svcState(s) || "inactive";
        for (const state of ["active", "failed", "inactive"])
          add(
            "node_systemd_unit_state",
            Object.assign(
              { name: `${h.svcName ? h.svcName(s) : s}.service`.replace(/\.service\.service$/, ".service"), state },
              L,
            ),
            st === state || (state === "inactive" && !/^(active|failed)$/.test(st)) ? 1 : 0,
          );
      }
    }
    for (const c of Object.values(w.clusters)) {
      const K = { job: "kube-state-metrics", cluster: c.name };
      add("up", Object.assign({ instance: `kube-state-metrics.${c.name}:8080` }, { job: K.job }), 1);
      for (const n of c.nodes) {
        const ns = c.nodeState(n);
        add(
          "kube_node_status_condition",
          Object.assign({ node: n.name, condition: "Ready", status: "true" }, K),
          ns.ready ? 1 : 0,
        );
        add("kube_node_spec_unschedulable", Object.assign({ node: n.name }, K), n.cordoned ? 1 : 0);
      }
      for (const p of c.pods) {
        const st = c.podStatus(p);
        const P = Object.assign({ namespace: p.ns, pod: p.name }, K);
        add("kube_pod_status_ready", Object.assign({ condition: "true" }, P), st.ready ? 1 : 0);
        add("kube_pod_status_phase", Object.assign({ phase: st.phase }, P), 1);
        for (const ct of p.spec.containers || [])
          add("kube_pod_container_status_restarts_total", Object.assign({ container: ct.name }, P), st.restarts || 0);
      }
      for (const d of c.list("Deployment")) {
        const D = Object.assign({ namespace: d.metadata.namespace, deployment: d.metadata.name }, K);
        add("kube_deployment_spec_replicas", D, d.spec.replicas ?? 1);
        add("kube_deployment_status_replicas_available", D, c.readyCount(d.metadata.namespace, d.metadata.name));
      }
    }
    if (w.docker && w.features.has("docker")) {
      const cs = w.docker.containers;
      for (const state of ["running", "paused", "stopped"])
        add(
          "engine_daemon_container_states_containers",
          { job: "docker", instance: "bastion:9323", state },
          cs.filter((x) => (state === "stopped" ? !/^(running|paused)$/.test(x.status) : x.status === state)).length,
        );
    }
    // every HTTP request of the mission (curl, wget, probes from pods), by where it went and its answer;
    // counted as they come (the log only grows), so a long session stays cheap
    for (; http.seen < w.httpLog.length; http.seen++) {
      const r = w.httpLog[http.seen];
      if (HOSTS.includes(r.host)) continue;
      const instance = `${r.host}${r.port === 80 || r.port === 443 ? "" : ":" + r.port}`;
      const code = String(r.status || 0);
      const k = instance + " " + code;
      const cur = http.by.get(k);
      if (cur) cur.n++;
      else http.by.set(k, { L: { job: "http", instance, code }, n: 1 });
    }
    for (const { L, n } of http.by.values()) add("http_requests_total", L, n);
    return out;
  }
  const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

  /* ----------------------------------------------------------------- PromQL */
  class PromError extends Error {
    constructor(msg, type = "bad_data") {
      super(msg);
      this.type = type;
    }
  }
  const DUR = { ms: 1, s: 1e3, m: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3, y: 365 * 86400e3 };
  function duration(s) {
    const parts = String(s).match(/\d+(?:ms|[smhdwy])/g);
    if (!parts || parts.join("") !== s) return null;
    return parts.reduce((n, p) => {
      const m = /^(\d+)(ms|[smhdwy])$/.exec(p);
      return n + Number(m[1]) * DUR[m[2]];
    }, 0);
  }
  const AGG = ["sum", "avg", "min", "max", "count", "stddev", "topk", "bottomk", "group"];
  const KEYWORDS = [
    "by",
    "without",
    "on",
    "ignoring",
    "group_left",
    "group_right",
    "bool",
    "and",
    "or",
    "unless",
    "offset",
  ];

  function lex(src) {
    const toks = [];
    let i = 0;
    const col = () => i + 1;
    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === "#") break;
      const at = col();
      if (ch === '"' || ch === "'" || ch === "`") {
        let j = i + 1,
          v = "";
        while (j < src.length && src[j] !== ch) {
          if (src[j] === "\\" && ch !== "`") {
            const n = src[j + 1];
            v += n === "n" ? "\n" : n === "t" ? "\t" : n;
            j += 2;
          } else v += src[j++];
        }
        if (j >= src.length) throw new PromError(`1:${at}: parse error: unterminated quoted string ${ch}`);
        toks.push({ t: "str", v, at });
        i = j + 1;
        continue;
      }
      const num = /^(?:0x[0-9a-f]+|\d*\.?\d+(?:e[+-]?\d+)?|inf|nan)(?![\w:])/i.exec(src.slice(i));
      const dur = /^\d+(?:ms|[smhdwy])(?:\d+(?:ms|[smhdwy]))*/.exec(src.slice(i));
      if (dur && !/^\d*\.?\d+(?:e[+-]?\d+)?$/i.test(dur[0])) {
        toks.push({ t: "dur", v: dur[0], at });
        i += dur[0].length;
        continue;
      }
      if (num && /[\d.]/.test(ch)) {
        toks.push({ t: "num", v: Number(num[0]), at });
        i += num[0].length;
        continue;
      }
      const id = /^[a-zA-Z_:][\w:]*/.exec(src.slice(i));
      if (id) {
        const low = id[0].toLowerCase();
        if (low === "inf" || low === "nan") toks.push({ t: "num", v: low === "inf" ? Infinity : NaN, at });
        else toks.push({ t: "id", v: id[0], at });
        i += id[0].length;
        continue;
      }
      const op = /^(==|!=|=~|!~|<=|>=|[-+*/%^<>=(){}[\],])/.exec(src.slice(i));
      if (!op) throw new PromError(`1:${at}: parse error: unexpected character: '${ch}'`);
      toks.push({ t: "op", v: op[0], at });
      i += op[0].length;
    }
    toks.push({ t: "eof", v: "", at: src.length + 1 });
    return toks;
  }

  function parse(src) {
    if (!String(src).trim()) throw new PromError("1:1: parse error: no expression found in input");
    const toks = lex(String(src));
    let p = 0;
    const peek = (o = 0) => toks[p + o];
    const next = () => toks[p++];
    const isOp = (v) => peek().t === "op" && peek().v === v;
    const isId = (v) => peek().t === "id" && peek().v.toLowerCase() === v;
    const desc = (t) =>
      t.t === "eof"
        ? "end of input"
        : t.t === "str"
          ? `string "${t.v}"`
          : t.t === "num"
            ? `number "${t.v}"`
            : t.t === "dur"
              ? `duration "${t.v}"`
              : t.t === "id"
                ? `identifier "${t.v}"`
                : `"${t.v}"`;
    const fail = (t, what) => {
      throw new PromError(`1:${t.at}: parse error: unexpected ${desc(t)}${what ? ` in ${what}` : ""}`);
    };
    const want = (v, what) => {
      if (!isOp(v)) fail(peek(), what);
      return next();
    };
    function labelList(what) {
      want("(", what);
      const out = [];
      while (!isOp(")")) {
        const t = next();
        if (t.t !== "id") fail(t, what);
        out.push(t.v);
        if (isOp(",")) next();
        else if (!isOp(")")) fail(peek(), what);
      }
      next();
      return out;
    }
    const LEVELS = [["or"], ["and", "unless"], ["==", "!=", "<=", "<", ">=", ">"], ["+", "-"], ["*", "/", "%"]];
    function binary(level) {
      if (level === LEVELS.length) return power();
      let lhs = binary(level + 1);
      for (;;) {
        const t = peek();
        const op = t.t === "op" ? t.v : t.t === "id" ? t.v.toLowerCase() : null;
        if (!op || !LEVELS[level].includes(op)) return lhs;
        next();
        const node = { k: "bin", op, lhs, bool: false, match: null, group: null };
        if (isId("bool")) {
          if (level !== 2) fail(peek(), "binary expression");
          next();
          node.bool = true;
        }
        if (isId("on") || isId("ignoring")) {
          const how = next().v.toLowerCase();
          node.match = { how, labels: labelList("grouping opts") };
          if (isId("group_left") || isId("group_right")) {
            const side = next().v.toLowerCase();
            node.group = { side, labels: isOp("(") ? labelList("grouping opts") : [] };
          }
        }
        node.rhs = binary(level + 1);
        lhs = node;
      }
    }
    function power() {
      const lhs = unary();
      if (isOp("^")) {
        next();
        return { k: "bin", op: "^", lhs, rhs: power(), bool: false, match: null, group: null };
      }
      return lhs;
    }
    function unary() {
      if (isOp("-") || isOp("+")) {
        const t = next();
        const e = unary();
        return t.v === "-" ? { k: "neg", e } : e;
      }
      return postfix(primary());
    }
    function postfix(e) {
      for (;;) {
        if (isOp("[")) {
          const t = next();
          const d = next();
          if (d.t !== "dur" && !(d.t === "num" && Number.isInteger(d.v))) fail(d, "range");
          const ms = d.t === "num" ? d.v * 1000 : duration(d.v);
          if (isOp(":")) fail(peek(), "subquery");
          want("]", "range");
          if (e.k !== "sel") throw new PromError(`1:${t.at}: parse error: ranges only allowed for vector selectors`);
          e = { k: "range", sel: e, ms };
        } else if (isId("offset")) {
          next();
          const d = next();
          if (d.t !== "dur") fail(d, "offset");
          (e.k === "range" ? e.sel : e).offset = duration(d.v);
        } else return e;
      }
    }
    function selector(name, at) {
      const matchers = [];
      if (name) matchers.push({ l: "__name__", op: "=", v: name });
      if (isOp("{")) {
        next();
        while (!isOp("}")) {
          const l = next();
          if (l.t !== "id") fail(l, "label matching");
          const op = next();
          if (op.t !== "op" || !["=", "!=", "=~", "!~"].includes(op.v)) fail(op, "label matching");
          const v = next();
          if (v.t !== "str") fail(v, "label matching");
          let re = null;
          if (op.v === "=~" || op.v === "!~")
            try {
              re = new RegExp(`^(?:${v.v})$`);
            } catch (e) {
              throw new PromError(`1:${v.at}: parse error: error parsing regexp: ${v.v}`);
            }
          matchers.push({ l: l.v, op: op.v, v: v.v, re });
          if (isOp(",")) next();
          else if (!isOp("}")) fail(peek(), "label matching");
        }
        next();
      }
      if (!matchers.some((m) => (m.op === "=" && m.v !== "") || (m.op === "=~" && !m.re.test(""))))
        throw new PromError(`1:${at}: parse error: vector selector must contain at least one non-empty matcher`);
      return { k: "sel", matchers };
    }
    function primary() {
      const t = peek();
      if (t.t === "num") return (next(), { k: "num", v: t.v });
      if (t.t === "str") return (next(), { k: "str", v: t.v });
      if (isOp("(")) {
        next();
        const e = binary(0);
        want(")", "paren expression");
        return { k: "paren", e };
      }
      if (isOp("{")) return selector(null, t.at);
      if (t.t !== "id") fail(t);
      next();
      const low = t.v.toLowerCase();
      if (AGG.includes(low)) {
        let grouping = null;
        if (isId("by") || isId("without")) grouping = { how: next().v.toLowerCase(), labels: labelList("aggregation") };
        want("(", "aggregation");
        const args = [];
        while (!isOp(")")) {
          args.push(binary(0));
          if (isOp(",")) next();
          else if (!isOp(")")) fail(peek(), "aggregation");
        }
        next();
        if (!grouping && (isId("by") || isId("without")))
          grouping = { how: next().v.toLowerCase(), labels: labelList("aggregation") };
        const needParam = low === "topk" || low === "bottomk";
        if (args.length !== (needParam ? 2 : 1))
          throw new PromError(
            `1:${t.at}: parse error: wrong number of arguments for aggregate expression provided, expected ${needParam ? 2 : 1}, got ${args.length}`,
          );
        return { k: "agg", op: low, grouping, param: needParam ? args[0] : null, e: args[needParam ? 1 : 0] };
      }
      if (isOp("(")) {
        if (!FUNCS[t.v]) throw new PromError(`1:${t.at}: parse error: unknown function with name "${t.v}"`);
        next();
        const args = [];
        while (!isOp(")")) {
          args.push(binary(0));
          if (isOp(",")) next();
          else if (!isOp(")")) fail(peek(), "function call");
        }
        next();
        const f = FUNCS[t.v];
        if (args.length < f.args.length - (f.opt || 0) || args.length > f.args.length)
          throw new PromError(
            `1:${t.at}: parse error: expected ${f.args.length} argument(s) in call to "${t.v}", got ${args.length}`,
          );
        args.forEach((a, i) => {
          const want = f.args[i];
          const got = typeOf(a);
          if (want !== got && !(want === "scalar" && got === "scalar"))
            throw new PromError(
              `1:${t.at}: parse error: expected type ${TYPE_NAME[want]} in call to function "${t.v}", got ${TYPE_NAME[got]}`,
            );
        });
        return { k: "call", f: t.v, args };
      }
      if (KEYWORDS.includes(low)) fail(t);
      return selector(t.v, t.at);
    }
    const e = binary(0);
    if (peek().t !== "eof") fail(peek());
    return e;
  }
  const TYPE_NAME = { scalar: "scalar", vector: "instant vector", matrix: "range vector", string: "string" };
  function typeOf(e) {
    if (e.k === "num") return "scalar";
    if (e.k === "str") return "string";
    if (e.k === "range") return "matrix";
    if (e.k === "paren") return typeOf(e.e);
    if (e.k === "neg") return typeOf(e.e);
    if (e.k === "call") return FUNCS[e.f].ret;
    if (e.k === "bin") return typeOf(e.lhs) === "scalar" && typeOf(e.rhs) === "scalar" ? "scalar" : "vector";
    return "vector";
  }

  /* functions: argument types, the type returned, how */
  const over = (fn) => ({ args: ["matrix"], ret: "vector", over: fn });
  const each = (fn) => ({ args: ["vector"], ret: "vector", each: fn });
  const sum = (a) => a.reduce((s, x) => s + x, 0);
  function increase(pts) {
    let inc = 0;
    for (let i = 1; i < pts.length; i++) {
      const d = pts[i][1] - pts[i - 1][1];
      inc += d >= 0 ? d : pts[i][1]; // a counter reset starts again from 0
    }
    return inc;
  }
  const FUNCS = {
    rate: over((pts, ms) => (pts.length < 2 ? null : increase(pts) / (ms / 1000))),
    irate: over((pts) => {
      if (pts.length < 2) return null;
      const [a, b] = pts.slice(-2);
      const d = b[1] - a[1];
      return (d >= 0 ? d : b[1]) / ((b[0] - a[0]) / 1000);
    }),
    increase: over((pts, ms) =>
      pts.length < 2 ? null : (increase(pts) * ms) / Math.max(SCRAPE, pts[pts.length - 1][0] - pts[0][0]),
    ),
    delta: over((pts) => (pts.length < 2 ? null : pts[pts.length - 1][1] - pts[0][1])),
    changes: over((pts) => pts.slice(1).filter((x, i) => x[1] !== pts[i][1]).length),
    resets: over((pts) => pts.slice(1).filter((x, i) => x[1] < pts[i][1]).length),
    avg_over_time: over((pts) => sum(pts.map((x) => x[1])) / pts.length),
    sum_over_time: over((pts) => sum(pts.map((x) => x[1]))),
    min_over_time: over((pts) => Math.min(...pts.map((x) => x[1]))),
    max_over_time: over((pts) => Math.max(...pts.map((x) => x[1]))),
    count_over_time: over((pts) => pts.length),
    last_over_time: over((pts) => pts[pts.length - 1][1]),
    abs: each(Math.abs),
    ceil: each(Math.ceil),
    floor: each(Math.floor),
    sqrt: each(Math.sqrt),
    exp: each(Math.exp),
    ln: each(Math.log),
    log2: each(Math.log2),
    log10: each(Math.log10),
    round: { args: ["vector", "scalar"], opt: 1, ret: "vector" },
    clamp_min: { args: ["vector", "scalar"], ret: "vector" },
    clamp_max: { args: ["vector", "scalar"], ret: "vector" },
    absent: { args: ["vector"], ret: "vector" },
    absent_over_time: { args: ["matrix"], ret: "vector" },
    sort: { args: ["vector"], ret: "vector" },
    sort_desc: { args: ["vector"], ret: "vector" },
    time: { args: [], ret: "scalar" },
    vector: { args: ["scalar"], ret: "vector" },
    scalar: { args: ["vector"], ret: "scalar" },
    predict_linear: { args: ["matrix", "scalar"], ret: "vector" },
  };

  /* --------------------------------------------------------------- evaluate */
  const dropName = (labels) => {
    const o = Object.assign({}, labels);
    delete o.__name__;
    return o;
  };
  function evaluate(node, t, db) {
    const ev = (e) => evaluate(e, t, db);
    switch (node.k) {
      case "num":
        return { type: "scalar", v: node.v };
      case "str":
        return { type: "string", v: node.v };
      case "paren":
        return ev(node.e);
      case "neg": {
        const r = ev(node.e);
        if (r.type === "scalar") return { type: "scalar", v: -r.v };
        return { type: "vector", items: r.items.map((x) => ({ labels: dropName(x.labels), v: -x.v })) };
      }
      case "sel":
        return { type: "vector", items: db.instant(node.matchers, t - (node.offset || 0)) };
      case "range":
        return { type: "matrix", items: db.range(node.sel.matchers, t - (node.sel.offset || 0), node.ms), ms: node.ms };
      case "call":
        return call(node, t, db);
      case "agg":
        return aggregate(node, ev(node.e), node.param ? ev(node.param).v : null);
      case "bin":
        return binop(node, ev(node.lhs), ev(node.rhs));
    }
    throw new PromError("unknown expression");
  }
  function call(node, t, db) {
    const f = FUNCS[node.f];
    const args = node.args.map((a) => evaluate(a, t, db));
    if (f.over)
      return {
        type: "vector",
        items: args[0].items
          .map((s) => ({ labels: dropName(s.labels), v: s.points.length ? f.over(s.points, args[0].ms) : null }))
          .filter((x) => x.v !== null && x.v !== undefined),
      };
    if (f.each)
      return { type: "vector", items: args[0].items.map((x) => ({ labels: dropName(x.labels), v: f.each(x.v) })) };
    const vec = args[0] && args[0].items;
    switch (node.f) {
      case "round": {
        const to = args[1] ? args[1].v : 1;
        return {
          type: "vector",
          items: vec.map((x) => ({ labels: dropName(x.labels), v: Math.round(x.v / to) * to })),
        };
      }
      case "clamp_min":
        return { type: "vector", items: vec.map((x) => ({ labels: dropName(x.labels), v: Math.max(x.v, args[1].v) })) };
      case "clamp_max":
        return { type: "vector", items: vec.map((x) => ({ labels: dropName(x.labels), v: Math.min(x.v, args[1].v) })) };
      case "absent":
      case "absent_over_time": {
        if (vec.length) return { type: "vector", items: [] };
        const sel = node.args[0].k === "range" ? node.args[0].sel : node.args[0];
        const labels = {};
        if (sel.k === "sel") for (const m of sel.matchers) if (m.op === "=" && m.l !== "__name__") labels[m.l] = m.v;
        return { type: "vector", items: [{ labels, v: 1 }] };
      }
      case "sort":
        return { type: "vector", items: vec.slice().sort((a, b) => a.v - b.v) };
      case "sort_desc":
        return { type: "vector", items: vec.slice().sort((a, b) => b.v - a.v) };
      case "time":
        return { type: "scalar", v: t / 1000 };
      case "vector":
        return { type: "vector", items: [{ labels: {}, v: args[0].v }] };
      case "scalar":
        return { type: "scalar", v: vec.length === 1 ? vec[0].v : NaN };
      case "predict_linear": {
        const ahead = args[1].v;
        return {
          type: "vector",
          items: args[0].items
            .filter((s) => s.points.length > 1)
            .map((s) => {
              const n = s.points.length;
              const xs = s.points.map((p) => (p[0] - t) / 1000);
              const ys = s.points.map((p) => p[1]);
              const mx = sum(xs) / n,
                my = sum(ys) / n;
              const cov = sum(xs.map((x, i) => (x - mx) * (ys[i] - my)));
              const vx = sum(xs.map((x) => (x - mx) ** 2));
              const slope = vx ? cov / vx : 0;
              return { labels: dropName(s.labels), v: my - slope * mx + slope * ahead };
            }),
        };
      }
    }
    throw new PromError(`function "${node.f}" is not supported here`);
  }
  function groupKey(labels, g) {
    if (!g) return { k: "", labels: {} };
    const out = {};
    if (g.how === "by") for (const l of g.labels) if (labels[l] !== undefined) out[l] = labels[l];
    if (g.how === "without")
      for (const [l, v] of Object.entries(labels)) if (l !== "__name__" && !g.labels.includes(l)) out[l] = v;
    return { k: key(out), labels: out };
  }
  function aggregate(node, r, param) {
    if (r.type !== "vector")
      throw new PromError(`expected type instant vector in aggregation expression, got ${TYPE_NAME[r.type]}`);
    const groups = new Map();
    for (const x of r.items) {
      const g = groupKey(x.labels, node.grouping);
      if (!groups.has(g.k)) groups.set(g.k, { labels: g.labels, xs: [] });
      groups.get(g.k).xs.push(x);
    }
    const out = [];
    for (const { labels, xs } of groups.values()) {
      const vs = xs.map((x) => x.v);
      switch (node.op) {
        case "sum":
          out.push({ labels, v: sum(vs) });
          break;
        case "avg":
          out.push({ labels, v: sum(vs) / vs.length });
          break;
        case "min":
          out.push({ labels, v: Math.min(...vs) });
          break;
        case "max":
          out.push({ labels, v: Math.max(...vs) });
          break;
        case "count":
          out.push({ labels, v: vs.length });
          break;
        case "group":
          out.push({ labels, v: 1 });
          break;
        case "stddev": {
          const m = sum(vs) / vs.length;
          out.push({ labels, v: Math.sqrt(sum(vs.map((v) => (v - m) ** 2)) / vs.length) });
          break;
        }
        case "topk":
        case "bottomk":
          xs.slice()
            .sort((a, b) => (node.op === "topk" ? b.v - a.v : a.v - b.v))
            .slice(0, Math.max(0, Math.floor(param)))
            .forEach((x) => out.push(x));
          break;
      }
    }
    return { type: "vector", items: out };
  }
  const ARITH = {
    "+": (a, b) => a + b,
    "-": (a, b) => a - b,
    "*": (a, b) => a * b,
    "/": (a, b) => a / b,
    "%": (a, b) => a % b,
    "^": (a, b) => a ** b,
    "==": (a, b) => a === b,
    "!=": (a, b) => a !== b,
    ">": (a, b) => a > b,
    "<": (a, b) => a < b,
    ">=": (a, b) => a >= b,
    "<=": (a, b) => a <= b,
  };
  const COMPARE = ["==", "!=", ">", "<", ">=", "<="];
  function signature(labels, match) {
    const o = {};
    for (const [l, v] of Object.entries(labels)) {
      if (l === "__name__") continue;
      if (!match) o[l] = v;
      else if (match.how === "on" ? match.labels.includes(l) : !match.labels.includes(l)) o[l] = v;
    }
    return key(o);
  }
  function binop(node, a, b) {
    const op = node.op;
    const cmp = COMPARE.includes(op);
    if (["and", "or", "unless"].includes(op)) {
      if (a.type !== "vector" || b.type !== "vector")
        throw new PromError(`set operator "${op}" not allowed in binary scalar expression`);
      const right = new Set(b.items.map((x) => signature(x.labels, node.match)));
      if (op === "and")
        return { type: "vector", items: a.items.filter((x) => right.has(signature(x.labels, node.match))) };
      if (op === "unless")
        return { type: "vector", items: a.items.filter((x) => !right.has(signature(x.labels, node.match))) };
      const left = new Set(a.items.map((x) => signature(x.labels, node.match)));
      return {
        type: "vector",
        items: a.items.concat(b.items.filter((x) => !left.has(signature(x.labels, node.match)))),
      };
    }
    const fn = ARITH[op];
    if (a.type === "scalar" && b.type === "scalar") {
      if (cmp && !node.bool) throw new PromError("comparisons between scalars must use BOOL modifier");
      const v = fn(a.v, b.v);
      return { type: "scalar", v: typeof v === "boolean" ? Number(v) : v };
    }
    if (a.type === "string" || b.type === "string")
      throw new PromError(`binary expression must contain only scalar and instant vector types`);
    // vector and scalar: a comparison keeps the series that pass (with their value), bool gives 0/1
    if (a.type === "scalar" || b.type === "scalar") {
      const vec = a.type === "vector" ? a : b;
      const s = a.type === "scalar" ? a.v : b.v;
      const items = [];
      for (const x of vec.items) {
        const r = a.type === "vector" ? fn(x.v, s) : fn(s, x.v);
        if (cmp && !node.bool) {
          if (r) items.push(x);
        } else items.push({ labels: dropName(x.labels), v: typeof r === "boolean" ? Number(r) : r });
      }
      return { type: "vector", items };
    }
    // vector and vector: series are matched by their labels (or on()/ignoring())
    const many = node.group ? node.group.side : null;
    const one = many === "group_left" ? b : many === "group_right" ? a : b;
    const index = new Map();
    for (const x of one.items) {
      const s = signature(x.labels, node.match);
      if (index.has(s))
        throw new PromError(
          `found duplicate series for the match group ${s.replace(/=/g, "=")} on the ${one === b ? "right" : "left"} hand-side of the operation; many-to-many matching not allowed: matching labels must be unique on one side`,
          "execution",
        );
      index.set(s, x);
    }
    const seen = new Set();
    const items = [];
    for (const x of (one === b ? a : b).items) {
      const s = signature(x.labels, node.match);
      const y = index.get(s);
      if (!y) continue;
      if (!many) {
        if (seen.has(s))
          throw new PromError(
            `multiple matches for labels: many-to-one matching must be explicit (group_left/group_right)`,
            "execution",
          );
        seen.add(s);
      }
      const [l, r] = one === b ? [x, y] : [y, x];
      const v = fn(l.v, r.v);
      const labels = cmp && !node.bool ? l.labels : dropName(many ? x.labels : l.labels);
      if (many && node.group.labels.length)
        for (const g of node.group.labels) if (y.labels[g] !== undefined) labels[g] = y.labels[g];
      if (cmp && !node.bool) {
        if (v) items.push({ labels, v: l.v });
      } else items.push({ labels, v: typeof v === "boolean" ? Number(v) : v });
    }
    return { type: "vector", items };
  }

  /* ----------------------------------------------------------------- alerts */
  const RULES = [
    {
      alert: "HostDiskAlmostFull",
      expr: 'node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"} * 100 < 10',
      for: 60e3,
      severity: "warning",
      summary: "Disk on {{ $labels.instance }} is almost full ({{ $value }}% left)",
    },
    {
      alert: "SystemdUnitFailed",
      expr: 'node_systemd_unit_state{state="failed"} == 1',
      for: 60e3,
      severity: "critical",
      summary: "{{ $labels.name }} on {{ $labels.instance }} has failed",
    },
    {
      alert: "HostHighLoad",
      expr: "node_load1 > 2",
      for: 300e3,
      severity: "warning",
      summary: "Load on {{ $labels.instance }} is {{ $value }}",
    },
    {
      alert: "KubePodNotReady",
      expr: 'kube_pod_status_ready{condition="true"} == 0',
      for: 60e3,
      severity: "warning",
      summary: "Pod {{ $labels.namespace }}/{{ $labels.pod }} is not ready",
    },
    {
      alert: "KubeDeploymentReplicasMismatch",
      expr: "kube_deployment_spec_replicas != kube_deployment_status_replicas_available",
      for: 60e3,
      severity: "warning",
      summary: "Deployment {{ $labels.namespace }}/{{ $labels.deployment }} has {{ $value }} of its replicas wanted",
    },
  ];
  RULES.forEach((r) => (r.ast = parse(r.expr)));
  const fmtNum = (v) =>
    Number.isNaN(v) ? "NaN" : v === Infinity ? "+Inf" : v === -Infinity ? "-Inf" : String(round(v, 6));

  /* ---------------------------------------------------------------- Monitor */
  class Monitor {
    constructor(w) {
      this.w = w;
      this.samples = []; // [{t, series: Map(key -> {labels, value})}]
      this.queries = []; // what was asked through the API (missions check these)
      this.httpCount = { seen: 0, by: new Map() }; // http_requests_total, counted from World.httpLog as it grows
    }
    /* The state the mission starts in has been there for a while: half an hour of it, with slow waves,
     * made up only when something reads that far back (most sessions never look). */
    start() {
      this.startAt = this.w.now();
      this.base = this.snapshot();
      this.samples.push({ t: this.startAt, series: this.base });
      this.made = new Map();
    }
    pastSample(t) {
      const at = Math.floor(t / (SCRAPE * 2)) * SCRAPE * 2;
      if (at < this.startAt - BACK) return null;
      if (this.made.has(at)) return this.made.get(at);
      const now = this.startAt;
      const cur = this.base;
      const series = new Map();
      for (const [k, s] of cur) {
        let v = s.value;
        const n = s.labels.__name__;
        if (n === "node_load1" || n === "node_memory_MemAvailable_bytes") {
          s.phase = s.phase || [(U.hash(k) % 628) / 100, (U.hash(k + "b") % 628) / 100];
          // slow waves (a few minutes long), different for each series
          const wave = Math.sin((at - now) / 240e3 + s.phase[0]) * 0.6 + Math.sin((at - now) / 97e3 + s.phase[1]) * 0.4;
          v = n === "node_load1" ? round(Math.max(0.01, v * (1 + 0.35 * wave)), 2) : Math.round(v * (1 + 0.02 * wave));
        } else if (n === "node_filesystem_avail_bytes") {
          const size = (cur.get(k.replace("avail", "size")) || s).value;
          if (s.value < 0.2 * size) v = Math.round(v + ((now - at) / BACK) * 0.03 * size); // it filled up
        } else if (n === "http_requests_total") continue;
        series.set(k, { labels: s.labels, value: v });
      }
      const sample = { t: at, series };
      this.made.set(at, sample);
      return sample;
    }
    snapshot() {
      const m = new Map();
      // the labels of a series are always made in the same order here, so they need no sorting
      for (const s of collect(this.w, this.httpCount)) m.set(JSON.stringify(s.labels), s);
      return m;
    }
    // after each command; commands a moment apart (tests, pasted lines) share one sample, taken when read
    record() {
      const t = this.w.now();
      const last = this.samples[this.samples.length - 1];
      if (last && t - last.t < 2000) {
        this.dirty = true;
        return;
      }
      this.dirty = false;
      this.samples.push({ t, series: this.snapshot() });
      if (this.samples.length > KEEP) this.samples.splice(0, this.samples.length - KEEP);
    }
    flush() {
      if (!this.dirty) return;
      this.dirty = false;
      this.samples[this.samples.length - 1].series = this.snapshot();
    }
    // a sample now and then while nothing runs (pods that start, the dashboard that is open)
    tick() {
      this.flush();
      const last = this.samples[this.samples.length - 1];
      if (!last || this.w.now() - last.t >= SCRAPE) this.record();
    }
    // the earliest time there is a sample for
    first() {
      return this.startAt !== undefined ? this.startAt - BACK : this.samples[0] ? this.samples[0].t : this.w.now();
    }
    sampleAt(t) {
      if (this.startAt !== undefined && t < this.samples[0].t) return this.pastSample(t);
      let lo = 0,
        hi = this.samples.length - 1,
        hit = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (this.samples[mid].t <= t) {
          hit = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      return hit < 0 ? null : this.samples[hit];
    }
    names() {
      this.flush();
      const out = new Set();
      for (const s of this.samples.slice(-1)[0].series.values()) out.add(s.labels.__name__);
      out.add("ALERTS");
      return [...out].sort();
    }
    // the series of a sample that match, ALERTS made from the rules
    pick(matchers, t) {
      const name = matchers.find((m) => m.l === "__name__" && m.op === "=");
      const s = this.sampleAt(t);
      let all = s ? [...s.series.values()] : [];
      if (!name || name.v === "ALERTS" || matchers.some((m) => m.l === "__name__" && m.op !== "="))
        all = all.concat(
          this.alerts(t).map((a) => ({
            labels: Object.assign({ __name__: "ALERTS", alertname: a.labels.alertname, alertstate: a.state }, a.labels),
            value: 1,
          })),
        );
      return all.filter((x) =>
        matchers.every((m) => {
          const v = x.labels[m.l] ?? "";
          return m.op === "=" ? v === m.v : m.op === "!=" ? v !== m.v : m.op === "=~" ? m.re.test(v) : !m.re.test(v);
        }),
      );
    }
    instant(matchers, t) {
      return this.pick(matchers, t).map((x) => ({ labels: x.labels, v: x.value }));
    }
    // a range read as 15 s scrapes of the state
    range(matchers, t, ms) {
      const out = new Map();
      const first = this.first();
      for (let at = Math.floor(t / SCRAPE) * SCRAPE; at > t - ms; at -= SCRAPE) {
        if (at < first) break;
        for (const x of this.pick(matchers, at)) {
          const k = key(x.labels);
          if (!out.has(k)) out.set(k, { labels: x.labels, points: [] });
          out.get(k).points.unshift([at, x.value]);
        }
      }
      return [...out.values()];
    }
    db(depth = 0) {
      return {
        instant: (m, t) =>
          (depth
            ? this.pick(
                m.filter((x) => x.v !== "ALERTS"),
                t,
              )
            : this.instant(m, t)
          ).map((x) => ({ labels: x.labels, v: x.v ?? x.value })),
        range: (m, t, ms) => this.range(m, t, ms),
      };
    }
    // alert rules: firing when the condition held for the rule's "for", pending before that
    alerts(t = this.w.now()) {
      if (this._alerting) return [];
      this.flush();
      this._alerting = true;
      try {
        const out = [];
        for (const r of RULES) {
          const now = evaluate(r.ast, t, this.db(1));
          for (const x of now.items) {
            const labels = Object.assign({ alertname: r.alert }, dropName(x.labels), { severity: r.severity });
            const k = signature(x.labels);
            let since = t;
            const first = this.first();
            for (let at = t - SCRAPE; at >= first; at -= SCRAPE) {
              const back = evaluate(r.ast, at, this.db(1));
              if (!back.items.some((y) => signature(y.labels) === k)) break;
              since = at;
              if (t - since > BACK + r.for) break;
            }
            const value = round(x.v, 2);
            out.push({
              labels,
              annotations: {
                summary: r.summary
                  .replace(/\{\{\s*\$labels\.(\w+)\s*\}\}/g, (_, l) => x.labels[l] ?? "")
                  .replace(/\{\{\s*\$value\s*\}\}/g, fmtNum(value)),
              },
              state: t - since >= r.for ? "firing" : "pending",
              activeAt: new Date(since).toISOString(),
              value: fmtNum(x.v),
              rule: r,
            });
          }
        }
        return out;
      } finally {
        this._alerting = false;
      }
    }
    query(q, t = this.w.now()) {
      this.flush();
      const r = evaluate(parse(q), t, this.db());
      return r;
    }
    queryRange(q, start, end, step) {
      this.flush();
      const ast = parse(q);
      const out = new Map();
      if (typeOf(ast) === "matrix" || typeOf(ast) === "string")
        throw new PromError(
          `invalid expression type "${TYPE_NAME[typeOf(ast)]}" for range query, must be Scalar or instant Vector`,
        );
      for (let t = start; t <= end; t += step) {
        const r = evaluate(ast, t, this.db());
        const items = r.type === "scalar" ? [{ labels: {}, v: r.v }] : r.items;
        for (const x of items) {
          const k = key(x.labels);
          if (!out.has(k)) out.set(k, { labels: x.labels, points: [] });
          out.get(k).points.push([t, x.v]);
        }
      }
      return [...out.values()];
    }

    /* ------------------------------------------------------------- HTTP API */
    http(req) {
      if (!HOSTS.includes(req.host)) return null;
      const target = { kind: "prometheus" };
      if (req.port !== 9090)
        return {
          error: `curl: (7) Failed to connect to ${req.host} port ${req.port} after 0 ms: Couldn't connect to server`,
          target,
        };
      if (req.scheme === "https")
        return { error: "curl: (35) OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number", target };
      this.record();
      this.flush();
      const [path, qs = ""] = req.path.split("?");
      const params = {};
      // a form POST (curl -d / --data-urlencode without -G) carries the same parameters in its body
      const form = req.method === "POST" ? String(req.body || "") : "";
      for (const part of (qs + "&" + form).split("&").filter(Boolean)) {
        const i = part.indexOf("=");
        const k = dec(i < 0 ? part : part.slice(0, i));
        const v = i < 0 ? "" : dec(part.slice(i + 1));
        (params[k] = params[k] || []).push(v);
      }
      const one = (k) => (params[k] ? params[k][params[k].length - 1] : undefined);
      const ok = (data, extra) => ({
        status: 200,
        server: "",
        body: JSON.stringify(Object.assign({ status: "success", data }, extra || {})),
        target,
      });
      const bad = (msg, type = "bad_data", status = 400) => ({
        status,
        server: "",
        body: JSON.stringify({ status: "error", errorType: type, error: msg }),
        target,
      });
      const now = this.w.now();
      // a time a moment before now (the client read its clock before this sample was taken) is now
      const time = (v, def) => {
        if (v === undefined || v === "") return def;
        const near = (ms) => (ms < now && ms > now - 2000 ? now : ms);
        if (/^-?\d+(\.\d+)?$/.test(v)) return near(Math.round(Number(v) * 1000));
        const d = Date.parse(v);
        return Number.isNaN(d) ? null : near(d);
      };
      const vec = (items, t) => items.map((x) => ({ metric: x.labels, value: [t / 1000, fmtNum(x.v)] }));
      switch (path.replace(/\/+$/, "") || "/") {
        case "/":
          return {
            status: 302,
            location: `http://${req.host}:9090/query`,
            server: "",
            body: '<a href="/query">Found</a>.\n\n',
            target,
          };
        case "/query":
        case "/graph":
          return {
            status: 200,
            server: "",
            body: '<!doctype html><html lang="en"><head><title>Prometheus Time Series Collection and Processing Server</title></head><body><div id="root"></div></body></html>\n',
            target,
          };
        case "/-/healthy":
          return { status: 200, server: "", body: "Prometheus Server is Healthy.\n", target };
        case "/-/ready":
          return { status: 200, server: "", body: "Prometheus Server is Ready.\n", target };
        case "/api/v1/query": {
          const q = one("query");
          if (q === undefined) return bad('invalid parameter "query": parse error: no expression found in input');
          const t = time(one("time"), now);
          if (t === null) return bad(`invalid parameter "time": cannot parse "${one("time")}" to a valid timestamp`);
          this.queries.push({ q, at: now, range: false });
          try {
            const r = this.query(q, t);
            if (r.type === "scalar" || r.type === "string")
              return ok({ resultType: r.type, result: [t / 1000, r.type === "scalar" ? fmtNum(r.v) : r.v] });
            if (r.type === "matrix")
              return ok({
                resultType: "matrix",
                result: r.items.map((s) => ({
                  metric: s.labels,
                  values: s.points.map(([pt, v]) => [pt / 1000, fmtNum(v)]),
                })),
              });
            return ok({ resultType: "vector", result: vec(r.items, t) });
          } catch (e) {
            if (!(e instanceof PromError)) throw e;
            return bad(`invalid parameter "query": ${e.message}`, e.type, e.type === "execution" ? 422 : 400);
          }
        }
        case "/api/v1/query_range": {
          const q = one("query");
          const start = time(one("start"));
          const end = time(one("end"));
          if (start === undefined || start === null)
            return bad(`invalid parameter "start": cannot parse "${one("start") || ""}" to a valid timestamp`);
          if (end === undefined || end === null)
            return bad(`invalid parameter "end": cannot parse "${one("end") || ""}" to a valid timestamp`);
          if (end < start) return bad('invalid parameter "end": end timestamp must not be before start time');
          const sv = one("step") || "";
          const step = /^\d+(\.\d+)?$/.test(sv) ? Number(sv) * 1000 : duration(sv);
          if (!step) return bad(`invalid parameter "step": cannot parse "${sv}" to a valid duration`);
          if ((end - start) / step > 11000)
            return bad(
              "exceeded maximum resolution of 11,000 points per timeseries. Try decreasing the query resolution (?step=XX)",
            );
          this.queries.push({ q, at: now, range: true });
          try {
            const series = this.queryRange(q || "", start, end, step);
            return ok({
              resultType: "matrix",
              result: series.map((s) => ({
                metric: s.labels,
                values: s.points.map(([pt, v]) => [pt / 1000, fmtNum(v)]),
              })),
            });
          } catch (e) {
            if (!(e instanceof PromError)) throw e;
            return bad(`invalid parameter "query": ${e.message}`, e.type, e.type === "execution" ? 422 : 400);
          }
        }
        case "/api/v1/labels": {
          const ls = new Set(["__name__"]);
          for (const s of this.samples.slice(-1)[0].series.values()) Object.keys(s.labels).forEach((l) => ls.add(l));
          return ok([...ls].sort());
        }
        case "/api/v1/series": {
          const ms = params["match[]"];
          if (!ms || !ms.length) return bad("no match[] parameter provided");
          try {
            const seen = new Map();
            for (const m of ms) {
              const ast = parse(m);
              if (ast.k !== "sel")
                return bad(
                  `invalid parameter "match[]": 1:1: parse error: unexpected expression, expected a vector selector`,
                );
              for (const x of this.pick(ast.matchers, now)) seen.set(key(x.labels), x.labels);
            }
            return ok([...seen.values()]);
          } catch (e) {
            if (!(e instanceof PromError)) throw e;
            return bad(`invalid parameter "match[]": ${e.message}`);
          }
        }
        case "/api/v1/targets": {
          const ups = this.pick([{ l: "__name__", op: "=", v: "up" }], now);
          return ok({
            activeTargets: ups.map((u) => ({
              discoveredLabels: { __address__: u.labels.instance, job: u.labels.job },
              labels: dropName(u.labels),
              scrapePool: u.labels.job,
              scrapeUrl: `http://${u.labels.instance}/metrics`,
              lastError: "",
              lastScrape: new Date(now - (U.hash(u.labels.instance) % 15) * 1000).toISOString(),
              lastScrapeDuration: 0.004 + (U.hash(u.labels.instance) % 30) / 1000,
              health: u.value ? "up" : "down",
              scrapeInterval: "15s",
              scrapeTimeout: "10s",
            })),
            droppedTargets: [],
          });
        }
        case "/api/v1/alerts":
          return ok({
            alerts: this.alerts(now).map((a) => ({
              labels: a.labels,
              annotations: a.annotations,
              state: a.state,
              activeAt: a.activeAt,
              value: a.value,
            })),
          });
        case "/api/v1/rules": {
          const al = this.alerts(now);
          return ok({
            groups: [
              {
                name: "corelab.rules",
                file: "/etc/prometheus/rules/corelab.yml",
                interval: 15,
                rules: RULES.map((r) => {
                  const mine = al.filter((a) => a.rule === r);
                  return {
                    state: mine.some((a) => a.state === "firing") ? "firing" : mine.length ? "pending" : "inactive",
                    name: r.alert,
                    query: r.expr,
                    duration: r.for / 1000,
                    labels: { severity: r.severity },
                    annotations: { summary: r.summary },
                    alerts: mine.map((a) => ({
                      labels: a.labels,
                      annotations: a.annotations,
                      state: a.state,
                      activeAt: a.activeAt,
                      value: a.value,
                    })),
                    health: "ok",
                    type: "alerting",
                  };
                }),
              },
            ],
          });
        }
        case "/federate": {
          const ms = params["match[]"] || [];
          try {
            const seen = new Map();
            for (const m of ms) {
              const ast = parse(m);
              if (ast.k === "sel") for (const x of this.pick(ast.matchers, now)) seen.set(key(x.labels), x);
            }
            return { status: 200, server: "", body: exposition([...seen.values()], now), target };
          } catch (e) {
            if (!(e instanceof PromError)) throw e;
            return bad(e.message);
          }
        }
      }
      const lab = /^\/api\/v1\/label\/([^/]+)\/values$/.exec(path);
      if (lab) {
        const l = dec(lab[1]);
        const vs = new Set();
        for (const s of this.samples.slice(-1)[0].series.values()) if (s.labels[l] !== undefined) vs.add(s.labels[l]);
        if (l === "__name__") vs.add("ALERTS");
        return ok([...vs].sort());
      }
      return { status: 404, server: "", body: "404 page not found\n", target };
    }
  }
  function dec(s) {
    try {
      return decodeURIComponent(String(s).replace(/\+/g, " "));
    } catch (e) {
      return s;
    }
  }
  // the text format: one line per series, grouped by name
  function exposition(series, now) {
    const by = new Map();
    for (const s of series) {
      const n = s.labels.__name__;
      if (!by.has(n)) by.set(n, []);
      by.get(n).push(s);
    }
    let out = "";
    for (const [n, list] of by) {
      out += `# TYPE ${n} ${/_total$/.test(n) ? "counter" : "untyped"}\n`;
      for (const s of list) {
        const ls = Object.entries(dropName(s.labels))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}="${String(v).replace(/["\\]/g, "\\$&")}"`)
          .join(",");
        out += `${n}{${ls}} ${fmtNum(s.value)} ${now}\n`;
      }
    }
    return out;
  }

  IG.Monitor = Monitor;
  IG.promql = { parse, lex, duration, PromError, RULES, FUNCS, typeOf, fmtNum, HOSTS };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
