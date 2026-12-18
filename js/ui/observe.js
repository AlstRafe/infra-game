/* The mission screen's two other views beside the racks: 構成図 (the network of the mission drawn
 * from the world: who reaches what, and how it is doing) and モニタ (a Grafana-like dashboard of the
 * lab's Prometheus, sim/monitor.js, with its alerts and a PromQL box). Both are SVG made from data. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const T = IG.t;
  const esc = (s) => U.escapeHtml(String(s));
  // the plate is dark in both themes: the dark steps of the chart palette, in a fixed order
  const SERIES = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23"];
  const ST = { ok: "#8cc98e", warn: "#e8b866", bad: "#f08b7e", off: "#6b6d73", info: "#8fb3ff" };
  const INK = "#c9cacd",
    SOFT = "#8b8d93",
    RULE = "rgba(255,255,255,.1)";

  /* ------------------------------------------------------------- 構成図 */
  const worst = (xs) => (xs.includes("bad") ? "bad" : xs.includes("warn") ? "warn" : xs.length ? "ok" : "off");
  // the groups of the map: { id, title, sub, state, rows: [[{label, sub, state, tip, id}]], edges: [[fromId, toId, state]] }
  function groupsOf(w) {
    const groups = [];
    const nodeHosts = new Set(Object.values(w.clusters).flatMap((c) => c.nodes.map((n) => n.host).filter(Boolean)));
    const hosts = Object.values(w.hosts).filter((h) => h.name !== "bastion" && !nodeHosts.has(h.name));
    if (hosts.length)
      groups.push({
        id: "hosts",
        title: T("サーバー"),
        sub: `${hosts.length}`,
        rows: [
          hosts.map((h) => {
            const svcs = Object.keys(h.services).filter((s) => !/^(ssh|sshd)$/.test(s));
            const states = svcs.map((s) =>
              h.svcState(s) === "active" ? "ok" : h.svcState(s) === "failed" ? "bad" : "off",
            );
            const disk = h.diskPct();
            const st = worst([...states, ...(disk >= 90 ? ["bad"] : disk >= 80 ? ["warn"] : [])]);
            return {
              id: "host:" + h.name,
              label: h.name,
              sub: h.ip,
              state: st === "off" ? "ok" : st,
              tip: [`${h.name} ${h.ip}`, ...svcs.map((s) => `${s}: ${h.svcState(s)}`), `disk ${disk}%`],
            };
          }),
        ],
      });
    if (w.docker && w.features.has("docker")) {
      const D = w.docker;
      const nets = new Map();
      for (const c of D.containers)
        for (const n of D.netsOf(c)) {
          if (!nets.has(n)) nets.set(n, []);
          nets.get(n).push(c);
        }
      groups.push({
        id: "docker",
        title: "Docker",
        sub: `${D.containers.filter((c) => c.status === "running").length}/${D.containers.length} running`,
        rows: nets.size
          ? [...nets].map(([n, cs]) =>
              [
                { id: "net:" + n, label: n, sub: "network", state: "info", kind: "label", tip: [`network ${n}`] },
              ].concat(
                cs.map((c) => ({
                  id: "ctr:" + c.name,
                  label: c.name,
                  sub: c.status === "running" && c.ports.length ? ":" + c.ports.map((p) => p.host).join(",") : c.status,
                  state: c.status === "running" ? "ok" : c.meta.kind === "tool" ? "off" : "bad",
                  tip: [`${c.name} (${c.imageRef})`, c.status, ...D.netsOf(c).map((x) => `${x}: ${D.ipOf(c, x)}`)],
                })),
              ),
            )
          : [[{ id: "docker:none", label: T("コンテナなし"), state: "off", kind: "label", tip: [] }]],
      });
    }
    for (const c of Object.values(w.clusters)) {
      const svcs = c
        .list("Service")
        .filter((s) => !/^kube-/.test(s.metadata.namespace) && s.metadata.name !== "kubernetes");
      const rows = [];
      const edges = [];
      const used = new Set();
      for (const s of svcs) {
        const sel = s.spec.selector || {};
        const pods = c.pods.filter(
          (p) =>
            p.ns === s.metadata.namespace &&
            Object.keys(sel).length &&
            Object.entries(sel).every(([k, v]) => p.labels[k] === v),
        );
        const ready = pods.filter((p) => c.podStatus(p).ready).length;
        const sid = `svc:${c.name}/${s.metadata.namespace}/${s.metadata.name}`;
        const row = [
          {
            id: sid,
            label: s.metadata.name,
            sub: `${s.spec.type || "ClusterIP"} :${(s.spec.ports || []).map((p) => p.port).join(",")}`,
            state: pods.length ? (ready ? (ready < pods.length ? "warn" : "ok") : "bad") : "bad",
            kind: "svc",
            tip: [
              `Service ${s.metadata.namespace}/${s.metadata.name}`,
              `${ready}/${pods.length} endpoints ready`,
              `selector ${
                Object.entries(sel)
                  .map(([k, v]) => `${k}=${v}`)
                  .join(",") || "-"
              }`,
            ],
          },
        ];
        for (const p of pods) {
          used.add(p);
          const st = c.podStatus(p);
          const pid = `pod:${c.name}/${p.ns}/${p.name}`;
          row.push({
            kind: "pod",
            id: pid,
            label: p.name.replace(/-[a-z0-9]{8,10}-([a-z0-9]{5})$/, "-…$1"),
            sub: st.display,
            state: st.ready ? "ok" : st.phase === "Pending" ? "warn" : "bad",
            tip: [`Pod ${p.ns}/${p.name}`, st.display, p.node || "-"],
          });
          edges.push([sid, pid, st.ready ? "ok" : "bad"]);
        }
        rows.push(row);
      }
      const rest = c.pods.filter((p) => !used.has(p));
      if (rest.length)
        rows.push(
          [
            {
              id: `nosvc:${c.name}`,
              label: T("Service なし"),
              state: "off",
              kind: "label",
              tip: [T("どの Service にも選ばれていない Pod")],
            },
          ].concat(
            rest.map((p) => {
              const st = c.podStatus(p);
              return {
                id: `pod:${c.name}/${p.ns}/${p.name}`,
                label: p.name.replace(/-[a-z0-9]{8,10}-([a-z0-9]{5})$/, "-…$1"),
                sub: st.display,
                state: st.ready ? "ok" : st.phase === "Pending" ? "warn" : "bad",
                tip: [`Pod ${p.ns}/${p.name}`, st.display, p.node || "-"],
              };
            }),
          ),
        );
      const nodes = c.nodes.map((n) => {
        const ns = c.nodeState(n);
        return {
          id: `node:${c.name}/${n.name}`,
          label: n.name.split(".")[0],
          sub: n.role,
          state: !ns.ready || ns.diskPressure ? "bad" : n.cordoned ? "warn" : "ok",
          kind: "node",
          tip: [`${n.name} ${n.ip}`, ns.ready ? "Ready" : "NotReady", n.cordoned ? "SchedulingDisabled" : ""].filter(
            Boolean,
          ),
        };
      });
      rows.push(nodes);
      const ctx = w.context();
      groups.push({
        id: "cluster:" + c.name,
        title: c.name,
        ghost: !(ctx && ctx.cluster === c.name),
        sub:
          (c.openshift ? "OpenShift" : c.flavor === "eks" ? "Amazon EKS" : "Kubernetes") +
          (ctx && ctx.cluster === c.name ? T(" · 接続中") : T(" · 未接続")),
        rows: rows.length
          ? rows
          : [[{ id: "empty:" + c.name, label: T("(リソースなし)"), state: "off", kind: "label", tip: [] }]],
        edges,
      });
    }
    if (w.harbor && w.features.has("harbor"))
      groups.push({
        id: "harbor",
        title: "Harbor",
        sub: w.harbor.host,
        rows: [
          Object.values(w.harbor.projects).map((p) => ({
            id: "proj:" + p.name,
            label: p.name,
            sub: p.public ? "public" : "private",
            state: "ok",
            tip: [`${Object.keys(p.repos).length} repositories`],
          })),
        ],
      });
    if (w.aws && w.features.has("aws")) {
      const A = w.aws;
      const row = A.instances.map((i) => {
        const sgs = i.sgIds.map((id) => A.sgs[id]).filter(Boolean);
        const open = sgs.some((s) =>
          s.ingress.some((r) => r.from <= 22 && r.to >= 22 && r.cidrs.includes("0.0.0.0/0")),
        );
        return {
          id: "ec2:" + i.id,
          label: i.name,
          sub: `${i.type} · ${i.state}`,
          state: i.state !== "running" ? "off" : open ? "warn" : "ok",
          tip: [
            i.id,
            i.publicIp ? `public ${i.publicIp}` : T("public IP なし"),
            ...sgs.flatMap((s) =>
              s.ingress.map(
                (r) => `${s.name}: ${r.proto}/${r.from}${r.to !== r.from ? "-" + r.to : ""} ← ${r.cidrs.join(", ")}`,
              ),
            ),
          ],
        };
      });
      const buckets = Object.values(A.buckets).map((b) => ({
        id: "s3:" + b.name,
        label: b.name.replace(/^corelab-/, ""),
        sub: "S3",
        state: A.bucketPublic(b) ? "bad" : "ok",
        kind: "node",
        tip: [`s3://${b.name}`],
      }));
      groups.push({
        id: "aws",
        title: "AWS",
        sub: "ap-northeast-1",
        rows: [row, buckets].filter((r) => r.length).length
          ? [row, buckets].filter((r) => r.length)
          : [[{ id: "aws:none", label: T("(リソースなし)"), state: "off", kind: "label", tip: [] }]],
      });
    }
    if (w.monitor)
      groups.push({
        id: "prometheus",
        title: "Prometheus",
        sub: "prometheus:9090",
        rows: [
          [
            {
              id: "prometheus",
              label: "prometheus",
              sub: ":9090",
              state: w.monitor.alerts().some((a) => a.state === "firing") ? "warn" : "ok",
              tip: [T("監視（クリックでモニタ）")],
            },
          ],
        ],
      });
    for (const g of groups)
      g.state = worst(
        g.rows
          .flat()
          .filter((n) => n.kind !== "label")
          .map((n) => n.state),
      );
    return groups;
  }
  // which group the requests of the last seconds went to, and whether they worked
  function trafficTo(w) {
    const now = w.now();
    const out = {};
    for (const r of w.httpLog.slice(-60)) {
      if (now - r.at > 8000) continue;
      let g = null;
      if (IG.promql && IG.promql.HOSTS.includes(r.host)) g = "prometheus";
      else if (r.target && r.target.cluster) g = "cluster:" + r.target.cluster;
      else if (r.target && r.target.kind === "container") g = "docker";
      else if (r.target && r.target.kind === "harbor") g = "harbor";
      else if (r.target && (r.target.kind === "ec2" || r.target.kind === "s3")) g = "aws";
      else if (r.target && r.target.kind === "host") g = "hosts";
      if (g) out[g] = out[g] === "bad" || !r.ok ? (r.ok ? out[g] : "bad") : "ok";
    }
    return out;
  }
  function netmap(w, width) {
    const groups = groupsOf(w);
    const W = Math.max(320, width || 640);
    const left = W < 480 ? 76 : 112;
    const gx = left + 46;
    const gw = W - gx - 8;
    const CH = 34,
      GAP = 6,
      HEAD = 26;
    let y = 8;
    const boxes = [];
    const pos = {};
    for (const g of groups) {
      const rowsY = [];
      let gy = y + HEAD;
      const lay = [];
      for (const row of g.rows) {
        const first = row[0] && (row[0].kind === "svc" || row[0].kind === "label") ? row[0] : null;
        const lead = first ? 128 : 0;
        const items = first ? row.slice(1) : row;
        const cw = Math.max(
          92,
          Math.min(150, Math.floor((gw - 16 - lead - (first ? 18 : 0)) / Math.max(1, Math.min(items.length, 5)) - GAP)),
        );
        const per = Math.max(1, Math.floor((gw - 16 - lead - (first ? 18 : 0) + GAP) / (cw + GAP)));
        const lines = Math.max(1, Math.ceil(items.length / per));
        if (first) {
          lay.push({ n: first, x: gx + 8, y: gy, w: lead, h: CH });
          pos[first.id] = { x: gx + 8, y: gy, w: lead, h: CH };
        }
        items.forEach((n, i) => {
          const x = gx + 8 + (first ? lead + 18 : 0) + (i % per) * (cw + GAP);
          const yy = gy + Math.floor(i / per) * (CH + GAP);
          lay.push({ n, x, y: yy, w: cw, h: CH });
          pos[n.id] = { x, y: yy, w: cw, h: CH };
        });
        rowsY.push(gy);
        gy += lines * (CH + GAP);
      }
      const h = gy - y + 2;
      boxes.push({ g, y, h, lay });
      y += h + 10;
    }
    const H = Math.max(y, 120);
    const by = Math.min(H / 2, 60) - 20;
    const traffic = trafficTo(w);
    const rect = (x, yy, w2, h2, st, kind) =>
      `<rect x="${x}" y="${yy}" width="${w2}" height="${h2}" rx="2" fill="${kind === "label" ? "transparent" : "rgba(255,255,255,.04)"}" stroke="${kind === "label" ? "transparent" : ST[st] || ST.off}" stroke-width="${st === "bad" ? 1.6 : 1}"${st === "off" ? ' stroke-dasharray="3 3"' : ""}/>`;
    const clip = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + "…" : String(s));
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(T("ネットワーク構成図"))}" font-family="var(--mono)" font-size="11">`;
    // the operator's machine
    svg += `<g class="nm-node"><title>bastion (operator)</title>${rect(8, by, left - 8, 40, "info")}<text x="16" y="${by + 17}" fill="${INK}" font-weight="600">bastion</text><text x="16" y="${by + 31}" fill="${SOFT}">${esc(T("あなた"))}</text></g>`;
    for (const b of boxes) {
      const mid = b.y + 13;
      const t = traffic[b.g.id];
      const ghost = !!b.g.ghost;
      svg += `<path d="M${left} ${by + 20} C ${left + 24} ${by + 20}, ${gx - 24} ${mid}, ${gx} ${mid}" fill="none" stroke="${t ? ST[t] : "rgba(255,255,255,.22)"}" stroke-width="${t ? 2 : 1}"${ghost ? ' stroke-dasharray="4 4"' : ""}${t ? ' class="nm-live"' : ""}/>`;
      svg += `<g><rect x="${gx}" y="${b.y}" width="${gw}" height="${b.h}" fill="rgba(255,255,255,.02)" stroke="${RULE}"/>`;
      svg += `<circle cx="${gx + 10}" cy="${mid}" r="4" fill="${ST[b.g.state] || ST.off}"/><text x="${gx + 20}" y="${mid + 4}" fill="${INK}" font-weight="600">${esc(clip(b.g.title, 28))}</text><text x="${gx + gw - 8}" y="${mid + 4}" fill="${SOFT}" text-anchor="end">${esc(clip(b.g.sub || "", 40))}</text></g>`;
      for (const [a, z, st] of b.g.edges || []) {
        const p = pos[a],
          q = pos[z];
        if (!p || !q) continue;
        svg += `<path d="M${p.x + p.w} ${p.y + p.h / 2} C ${p.x + p.w + 12} ${p.y + p.h / 2}, ${q.x - 12} ${q.y + q.h / 2}, ${q.x} ${q.y + q.h / 2}" fill="none" stroke="${ST[st]}" stroke-opacity=".7"/>`;
      }
      for (const { n, x, y: yy, w: w2, h: h2 } of b.lay) {
        const chars = Math.max(6, Math.floor((w2 - 22) / 6.6));
        svg += `<g class="nm-node" data-id="${esc(n.id)}"><title>${esc((n.tip || []).join("\n"))}</title>${rect(x, yy, w2, h2, n.state, n.kind)}`;
        if (n.kind !== "label") svg += `<circle cx="${x + 8}" cy="${yy + 11}" r="3" fill="${ST[n.state] || ST.off}"/>`;
        svg += `<text x="${x + (n.kind === "label" ? 2 : 16)}" y="${yy + 14}" fill="${n.kind === "label" ? SOFT : INK}">${esc(clip(n.label, chars))}</text>`;
        if (n.sub)
          svg += `<text x="${x + (n.kind === "label" ? 2 : 16)}" y="${yy + 27}" fill="${SOFT}" font-size="10">${esc(clip(n.sub, chars + 2))}</text>`;
        svg += "</g>";
      }
    }
    return svg + "</svg>";
  }

  /* ------------------------------------------------------------- モニタ */
  const STEP = 30e3,
    SPAN = 30 * 60e3;
  const PANELS = [
    {
      title: "ディスク使用率",
      unit: "%",
      max: 100,
      warnAt: 90,
      expr: '100 - node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"} * 100',
      label: "instance",
    },
    { title: "負荷（load1）", unit: "", expr: "node_load1", label: "instance" },
    {
      title: "メモリ使用率",
      unit: "%",
      max: 100,
      expr: "100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)",
      label: "instance",
    },
    {
      title: "止まったサービス",
      unit: "",
      expr: 'sum by (instance) (node_systemd_unit_state{state="failed"})',
      label: "instance",
      int: true,
    },
    {
      title: "Ready の Pod",
      unit: "",
      expr: 'sum by (namespace) (kube_pod_status_ready{condition="true"})',
      label: "namespace",
      int: true,
      need: "kube_pod_status_ready",
    },
    {
      title: "HTTP リクエスト（毎分）",
      unit: "/min",
      expr: "sum by (code) (rate(http_requests_total[2m]) * 60)",
      label: "code",
      need: "http_requests_total",
    },
  ];
  const short = (s) => String(s).replace(/:9100$/, "");
  const fmt = (v, unit) => {
    if (!Number.isFinite(v)) return String(v);
    const a = Math.abs(v);
    const n =
      a >= 1e9
        ? (v / 1e9).toFixed(1) + "G"
        : a >= 1e6
          ? (v / 1e6).toFixed(1) + "M"
          : a >= 1e3
            ? (v / 1e3).toFixed(1) + "k"
            : a >= 10 || Number.isInteger(v)
              ? String(Math.round(v * 10) / 10)
              : v.toFixed(2);
    return n + (unit === "%" ? "%" : "");
  };
  function nameOf(labels, by) {
    if (by && labels[by] !== undefined) return short(labels[by]);
    const ls = Object.entries(labels)
      .filter(([k]) => k !== "__name__" && k !== "job")
      .sort(([a], [b]) => (a === "alertname" ? -1 : b === "alertname" ? 1 : a.localeCompare(b)));
    const n = labels.__name__ || "";
    return n + (ls.length ? `{${ls.map(([k, v]) => `${k}="${short(v)}"`).join(", ")}}` : "") || "{}";
  }
  // one line chart: series [{name, points:[[t,v]]}] over [t0, t1]
  function chart(series, t0, t1, o = {}) {
    const W = o.width || 300,
      H = o.height || 110,
      L = 34,
      R = 6,
      TOP = 6,
      B = 16;
    const vals = series.flatMap((s) => s.points.map((p) => p[1])).filter(Number.isFinite);
    let hi = o.max !== undefined ? o.max : Math.max(1e-9, ...vals);
    const lo = o.max !== undefined ? 0 : Math.min(0, ...vals);
    if (o.max === undefined) {
      const pad = (hi - lo) * 0.12 || 1;
      hi = o.int ? Math.max(1, Math.ceil(hi + pad * 0.5)) : hi + pad;
    }
    if (hi === lo) hi = lo + 1;
    const x = (t) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
    const y = (v) => TOP + (1 - (v - lo) / (hi - lo)) * (H - TOP - B);
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none" class="mon-chart" font-family="var(--mono)" font-size="10" data-t0="${t0}" data-t1="${t1}" data-l="${L}" data-r="${R}">`;
    for (const f of [0, 0.5, 1]) {
      const v = lo + (hi - lo) * f;
      svg += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${RULE}"/><text x="${L - 4}" y="${y(v) + 3}" fill="${SOFT}" text-anchor="end">${esc(fmt(v, o.unit))}</text>`;
    }
    if (o.warnAt !== undefined && o.warnAt < hi)
      svg += `<line x1="${L}" x2="${W - R}" y1="${y(o.warnAt)}" y2="${y(o.warnAt)}" stroke="${ST.bad}" stroke-dasharray="4 3" stroke-opacity=".7"/>`;
    for (const m of [30, 15, 0]) {
      const t = t1 - m * 60e3;
      svg += `<text x="${x(t)}" y="${H - 3}" fill="${SOFT}" text-anchor="${m === 30 ? "start" : m === 0 ? "end" : "middle"}">${m ? `-${m}m` : T("いま")}</text>`;
    }
    series.forEach((s, i) => {
      const pts = s.points.filter((p) => Number.isFinite(p[1]));
      if (!pts.length) return;
      const d = pts.map((p, k) => `${k ? "L" : "M"}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join(" ");
      svg += `<path d="${d}" fill="none" stroke="${SERIES[i % SERIES.length]}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
    });
    svg += `<line class="mon-cross" x1="0" x2="0" y1="${TOP}" y2="${H - B}" stroke="${SOFT}" visibility="hidden" vector-effect="non-scaling-stroke"/>`;
    return svg + "</svg>";
  }
  function legend(series, unit) {
    return `<ul class="mon-legend">${series
      .map((s, i) => {
        const last = s.points.length ? s.points[s.points.length - 1][1] : NaN;
        return `<li><i style="background:${SERIES[i % SERIES.length]}"></i><span>${esc(s.name)}</span><b>${esc(fmt(last, unit))}</b></li>`;
      })
      .join("")}</ul>`;
  }

  class Dashboard {
    constructor(root) {
      this.root = root;
      this.world = null;
      this.data = new Map(); // chart element -> series, for the hover
      this.q = "";
      this.lastSig = "";
      this.lastAt = 0;
      root.addEventListener("submit", (e) => {
        const f = /** @type {HTMLElement} */ (e.target);
        if (!f.classList || !f.classList.contains("mon-q")) return;
        e.preventDefault();
        const inp = /** @type {HTMLInputElement} */ (f.querySelector("input"));
        this.q = inp.value.trim();
        this.render(true);
      });
      root.addEventListener("click", (e) => {
        const b = /** @type {HTMLElement} */ (e.target).closest("[data-promql]");
        if (!b) return;
        this.q = b.getAttribute("data-promql");
        this.render(true);
      });
      root.addEventListener("mousemove", (e) => this.hover(e));
      root.addEventListener("mouseleave", () => this.hover(null));
    }
    show(world) {
      if (this.world !== world) {
        this.world = world;
        this.q = "";
        this.lastSig = "";
      }
      this.render(true);
    }
    // called every half second while the view is open: draws again when a sample was added
    update() {
      const m = this.world && this.world.monitor;
      if (!m) return;
      m.tick();
      const last = m.samples[m.samples.length - 1];
      const sig = `${m.samples.length}:${last && last.t}`;
      if (sig !== this.lastSig || this.world.now() - this.lastAt > 10e3) this.render(false);
    }
    range(expr, t0, t1) {
      const m = this.world.monitor;
      return m.queryRange(expr, t0, t1, STEP);
    }
    render(force) {
      const w = this.world;
      const m = w && w.monitor;
      if (!m) {
        this.root.innerHTML = `<p class="mon-empty">${esc(T("このミッションには監視がありません。"))}</p>`;
        return;
      }
      const last = m.samples[m.samples.length - 1];
      this.lastSig = `${m.samples.length}:${last && last.t}`;
      this.lastAt = w.now();
      const active = document.activeElement;
      const typing =
        active && active.closest && active.closest(".mon-q") ? /** @type {HTMLInputElement} */ (active).value : null;
      if (typing !== null && !force) return; // do not draw over what is being typed
      const t1 = Math.floor(w.now() / STEP) * STEP + STEP;
      const t0 = t1 - SPAN;
      const names = new Set(m.names());
      const alerts = m.alerts();
      const firing = alerts.filter((a) => a.state === "firing");
      this.data.clear();
      let html = `<div class="mon-alerts ${firing.length ? "on" : ""}"><strong>${esc(firing.length ? T("発火中のアラート {n} 件", { n: firing.length }) : T("発火中のアラートはありません"))}</strong>`;
      if (alerts.length)
        html += `<ul>${alerts
          .map(
            (a) =>
              `<li class="${a.state}"><i aria-hidden="true">${a.state === "firing" ? "●" : "○"}</i><b>${esc(a.labels.alertname)}</b> <span>${esc(a.state)}</span> <code>${esc(short(a.labels.instance || a.labels.pod || a.labels.deployment || ""))}</code><small>${esc(a.annotations.summary)}</small></li>`,
          )
          .join("")}</ul>`;
      html += `</div><form class="mon-q"><label><span>PromQL</span><input type="text" spellcheck="false" autocomplete="off" placeholder='node_load1' value="${esc(typing !== null ? typing : this.q)}" aria-label="PromQL"></label><button type="submit" class="btn small">${esc(T("実行"))}</button></form>`;
      if (this.q) html += this.explore(t0, t1);
      html += `<div class="mon-grid">`;
      const ids = [];
      PANELS.forEach((p, i) => {
        if (p.need && !names.has(p.need)) return;
        if (p.expr.includes("node_") && !names.has("node_load1")) return;
        let series;
        try {
          series = this.range(p.expr, t0, t1).map((s) => ({ name: nameOf(s.labels, p.label), points: s.points }));
        } catch (e) {
          series = [];
        }
        series.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
        const more = series.length - SERIES.length;
        series = series.slice(0, SERIES.length);
        ids.push(i);
        html += `<section class="mon-panel"><h4><button type="button" class="linkish" data-promql="${esc(p.expr)}" title="${esc(T("この式を PromQL 欄で開く"))}">${esc(T(p.title))}</button></h4>${series.length ? chart(series, t0, t1, p) : `<p class="mon-empty">${esc(T("データなし"))}</p>`}${legend(series, p.unit)}${more > 0 ? `<small class="mon-more">${esc(T("ほか {n} 本", { n: more }))}</small>` : ""}</section>`;
        this.pending = this.pending || [];
        this.pending.push({ series, unit: p.unit });
      });
      html += `</div>`;
      this.root.innerHTML = html;
      const charts = this.root.querySelectorAll(".mon-chart");
      const sets = this.pending || [];
      charts.forEach((c, i) => this.data.set(c, sets[sets.length - charts.length + i]));
      this.pending = null;
      if (typing !== null) {
        const inp = /** @type {HTMLInputElement} */ (this.root.querySelector(".mon-q input"));
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
    // the PromQL box: a graph of the last 30 minutes and the values now
    explore(t0, t1) {
      const m = this.world.monitor;
      let now, series;
      try {
        now = m.query(this.q);
        series = now.type === "vector" || now.type === "scalar" ? this.range(this.q, t0, t1) : [];
      } catch (e) {
        return `<p class="mon-err" role="alert">${esc(e.message)}</p>`;
      }
      const rows =
        now.type === "scalar"
          ? [["scalar", now.v]]
          : now.type === "string"
            ? [["string", now.v]]
            : now.type === "matrix"
              ? now.items.map((s) => [nameOf(s.labels), s.points.length ? s.points[s.points.length - 1][1] : NaN])
              : now.items.map((x) => [nameOf(x.labels), x.v]);
      const sorted = series
        .map((s) => ({ name: nameOf(s.labels), points: s.points }))
        .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
      const shown = sorted.slice(0, SERIES.length);
      this.pending = this.pending || [];
      if (shown.length) this.pending.push({ series: shown, unit: "" });
      return `<section class="mon-explore">${shown.length ? chart(shown, t0, t1, { width: 600, height: 120 }) + legend(shown, "") : ""}<table class="mon-table"><thead><tr><th>${esc(T("系列"))}</th><th>${esc(T("いまの値"))}</th></tr></thead><tbody>${rows.length ? rows.map(([n, v]) => `<tr><td><code>${esc(n)}</code></td><td>${esc(typeof v === "number" ? IG.promql.fmtNum(v) : v)}</td></tr>`).join("") : `<tr><td colspan="2">${esc(T("結果なし（該当する系列がありません）"))}</td></tr>`}</tbody></table></section>`;
    }
    hover(e) {
      this.root.querySelectorAll(".mon-tip").forEach((x) => x.remove());
      this.root.querySelectorAll(".mon-cross").forEach((x) => x.setAttribute("visibility", "hidden"));
      if (!e) return;
      const svg = /** @type {Element} */ (e.target).closest && /** @type {Element} */ (e.target).closest(".mon-chart");
      if (!svg || !this.data.get(svg)) return;
      const { series, unit } = this.data.get(svg);
      const r = svg.getBoundingClientRect();
      const vb = /** @type {SVGSVGElement} */ (svg).viewBox.baseVal;
      const sx = ((e.clientX - r.left) / r.width) * vb.width;
      const L = Number(svg.getAttribute("data-l")),
        R = Number(svg.getAttribute("data-r"));
      const t0 = Number(svg.getAttribute("data-t0")),
        t1 = Number(svg.getAttribute("data-t1"));
      if (sx < L || sx > vb.width - R) return;
      const t = t0 + ((sx - L) / (vb.width - L - R)) * (t1 - t0);
      const at = Math.round(t / STEP) * STEP;
      const cross = svg.querySelector(".mon-cross");
      const cx = L + ((at - t0) / (t1 - t0)) * (vb.width - L - R);
      cross.setAttribute("x1", String(cx));
      cross.setAttribute("x2", String(cx));
      cross.setAttribute("visibility", "visible");
      const lines = series
        .map((s, i) => {
          const p = s.points.find((x) => x[0] === at);
          return p
            ? `<li><i style="background:${SERIES[i % SERIES.length]}"></i>${esc(s.name)} <b>${esc(fmt(p[1], unit))}</b></li>`
            : "";
        })
        .join("");
      if (!lines) return;
      const tip = document.createElement("div");
      tip.className = "mon-tip";
      tip.innerHTML = `<time>${esc(new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }))}</time><ul>${lines}</ul>`;
      const host = svg.parentElement;
      host.style.position = "relative";
      host.appendChild(tip);
      const left = ((cx / vb.width) * r.width) | 0;
      tip.style.left = `${Math.min(left + 10, r.width - tip.offsetWidth - 4)}px`;
      tip.style.top = "26px";
    }
  }

  IG.Observe = { netmap, groupsOf, Dashboard, PANELS };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
