/* How one gets to what runs in a cluster: the names and addresses of Services and pods, the endpoints behind a Service,
 * node ports, Ingress (Traefik), the Routes of OpenShift, and the API server over HTTP. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { KINDS, PLURALS } = IG.kinds;
  const { OVER } = IG.workloads;
  const isIp = (s) => /^\d+(\.\d+){3}$/.test(s);
  const refused = (host, port, ms = 2) =>
    `curl: (7) Failed to connect to ${host} port ${port} after ${ms} ms: Couldn't connect to server`;
  const late = (host, port) =>
    `curl: (28) Failed to connect to ${host} port ${port} after 10003 ms: Timeout was reached`;
  const nameless = (host) => `curl: (6) Could not resolve host: ${host}`;
  const CLASS = "kubernetes.io/ingress.class";
  // the page that the router of OpenShift shows when there is nothing behind a name
  const UNAVAILABLE =
    "<html><body><h1>Application is not available</h1><p>The application is currently not serving requests at this endpoint. It may not have been started or is still starting.</p></body></html>";
  const PUBLIC = /^\/(version|healthz|livez|readyz)\b/; // what everybody may ask the API server

  /** The part of a cluster (sim/k8s.js) that is the network. */
  IG.Reach = class extends /** @type {any} */ (IG.Live) {
    /* ------------------------------------------------------------ names */
    /** What a name means for a pod in a namespace, as CoreDNS sees it: {svc}, {svc, pod} (web-0.db: one pod of a headless
     * Service), {ip, pod} (10-244-1-5.lab.pod.cluster.local), or null. */
    named(host, ns) {
      const h = host.toLowerCase().replace(/\.$/, "");
      for (const t of [h, `${h}.${ns}.svc.cluster.local`, `${h}.svc.cluster.local`, `${h}.cluster.local`]) {
        const parts = t.split(".");
        if (parts.splice(-2).join(".") !== "cluster.local") continue;
        const what = parts.pop();
        const space = parts.pop();
        if (what === "pod" && parts.length === 1) {
          const ip = parts[0].replace(/-/g, ".");
          const pod = this.everyPod().find((p) => p.ns === space && p.ip === ip);
          if (pod) return { ip, pod };
        }
        if (what !== "svc" || !parts.length || parts.length > 2) continue;
        const svc = this.get("Service", space, parts[parts.length - 1]);
        if (!svc) continue;
        if (parts.length === 1) return { svc };
        const { name } = svc.metadata;
        const hit = (this.behindAll(svc) || []).find(
          ({ pod: { spec }, ready }) => ready && spec.subdomain === name && spec.hostname === parts[0],
        );
        if (hit) return { svc, pod: hit.pod };
      }
      return null;
    }
    dnsLookup(host, ns) {
      const at = this.named(host, ns);
      return at && at.svc && !at.pod ? at.svc : null;
    }
    /** Do the NetworkPolicies let a pod ask the DNS? */
    asksDns(me) {
      const dns = this.systemPods.find((p) => /^(coredns|dns-default)-/.test(p.name));
      return !dns || this.open(me, dns, dns.name.startsWith("dns-") ? 5353 : 53, "UDP");
    }
    /** Where a name or an address leads from a namespace (and from a pod, me): {svc}, {pod, ip}, {alias: a name outside},
     * {why: "name"}, or null: not in the cluster. */
    placeOf(name, ns, me) {
      if (isIp(name)) {
        const svc = this.list("Service").find((s) => s.spec.clusterIP === name);
        if (svc) return { svc };
        const pod = this.everyPod().find((p) => p.ip === name && !p.spec.hostNetwork);
        return pod ? { pod, ip: name } : null;
      }
      if (me && !this.asksDns(me)) return { why: "name" };
      const at = this.named(name, ns);
      if (!at) return /\.(svc|pod)(\.cluster\.local)?\.?$/.test(name) ? { why: "name" } : null;
      if (at.pod) return { pod: at.pod, ip: at.pod.ip };
      const { type, externalName, clusterIP } = at.svc.spec;
      if (type === "ExternalName") return { alias: externalName };
      if (clusterIP !== "None") return at;
      const all = this.endpoints(at.svc);
      if (!all.length) return { why: "name" };
      const { pod } = all[this.rr++ % all.length];
      return { pod, ip: pod.ip };
    }
    /** What CoreDNS answers for a full name: {status, rr: [[name, type, data]], soa, extra (the addresses of the names in
     * rr)}, or null: not of the cluster. */
    records(name, type) {
      const zone = "cluster.local";
      const start = Math.floor(this.world.now() / 1000);
      const soa = [zone, "SOA", `ns.dns.${zone}. hostmaster.${zone}. ${start} 7200 1800 86400 5`];
      const lost = { status: "NXDOMAIN", rr: [], soa };
      const found = (rr, extra = []) => ({ status: "NOERROR", rr, soa, extra });
      const is = (t, data) => found(type === t ? data.map((d) => [name, t, d]) : []);
      const back = /^(\d+)\.(\d+)\.(\d+)\.(\d+)\.in-addr\.arpa$/.exec(name);
      if (back) {
        const names = this.namesOf(back.slice(1).reverse().join("."));
        return names.length ? is("PTR", names) : null;
      }
      if (name !== zone && !name.endsWith("." + zone)) return null;
      if (type === "SOA") return found([soa]);
      if (name === zone) {
        const dns = this.openshift ? ["openshift-dns", "dns-default"] : ["kube-system", "kube-dns"];
        const svc = this.get("Service", ...dns);
        const full = `${dns[1]}.${dns[0]}.svc.${zone}`;
        const { rr } = is("NS", [full + "."]);
        return found(rr, svc && rr.length ? [[full, "A", svc.spec.clusterIP]] : []);
      }
      const [, port, proto, rest] = /^_([\w-]+)\._(tcp|udp|sctp)\.(.+)$/.exec(name) || [];
      const at = this.named(rest || name, "");
      if (!at) {
        // "svc.cluster.local" and "lab.svc.cluster.local" are there, but have no address
        const [, space] = /^(?:([^.]+)\.)?svc\.cluster\.local$/.exec(name) || [null, ""];
        return space === undefined || this.get("Namespace", null, space) ? found([]) : lost;
      }
      if (!at.svc) return is("A", [at.ip]);
      const { spec, metadata } = at.svc;
      const full = `${metadata.name}.${metadata.namespace}.svc.${zone}`;
      if (spec.type === "ExternalName") {
        const { externalName: other } = spec;
        const ip = type === "A" ? this.world.resolveName(other, { kind: "dns" }) : null;
        const alias = [name, "CNAME", other + "."];
        return found(ip ? [alias, [other, "A", ip]] : [alias]);
      }
      const behind = spec.clusterIP === "None" ? this.endpoints(at.svc).map((e) => e.pod) : null;
      if (behind && !behind.length) return lost;
      const ports = (spec.ports || []).filter(
        (p) => !rest || (p.name === port && (p.protocol || "TCP").toLowerCase() === proto),
      );
      if (rest && !ports.length) return lost;
      if (type === "SRV") {
        const to = behind
          ? behind.map((pod) => [`${this.labelOf(pod, at.svc)}.${full}`, "A", pod.ip])
          : [[full, "A", spec.clusterIP]];
        const all = to.flatMap(([host]) => ports.map((p) => ({ host, port: p.port })));
        return found(
          all.map((x) => [name, "SRV", `0 ${Math.floor(100 / all.length)} ${x.port} ${x.host}.`]),
          to,
        );
      }
      if (rest) return found([]);
      return is("A", at.pod ? [at.pod.ip] : behind ? behind.map((pod) => pod.ip) : [spec.clusterIP]);
    }
    /** The name of a pod in a Service: its own one, or its address. */
    labelOf(pod, svc) {
      const { hostname, subdomain } = pod.spec;
      return hostname && subdomain === svc.metadata.name ? hostname : pod.ip.replace(/\./g, "-");
    }
    /** The names that belong to an address: of the Service, or of the pod in every Service that leads to it. */
    namesOf(ip) {
      const full = ({ metadata: { name, namespace } }) => `${name}.${namespace}.svc.cluster.local.`;
      const all = this.list("Service");
      const own = all.find((s) => s.spec.clusterIP === ip);
      if (own) return [full(own)];
      return all.flatMap((s) =>
        this.endpoints(s)
          .filter((e) => e.pod.ip === ip)
          .map((e) => `${this.labelOf(e.pod, s)}.${full(s)}`),
      );
    }

    /* ------------------------------------------------------------ what is behind a Service */
    /** The pods behind a Service that are ready: [{pod, st}]. */
    endpoints(svc) {
      return (this.behindAll(svc) || []).filter((x) => x.ready).map(({ pod }) => ({ pod, st: this.podStatus(pod) }));
    }
    targetFor(pod, targetPort) {
      if (typeof targetPort === "string" && !/^\d+$/.test(targetPort)) {
        for (const c of this.mainsOf(pod)) {
          const p = (c.ports || []).find((x) => x.name === targetPort);
          if (p) return p.containerPort;
        }
        return NaN;
      }
      return Number(targetPort);
    }
    /** The addresses that somebody has written down for a Service without a selector: [{ip, port}]. */
    byHand(svc, sp) {
      const { namespace: ns, name } = svc.metadata;
      const lists = this.list("Endpoints", ns)
        .filter((o) => o.metadata.name === name)
        .flatMap((o) => (o.subsets || []).map((s) => ({ ips: (s.addresses || []).map((a) => a.ip), ports: s.ports })))
        .concat(
          this.list("EndpointSlice", ns)
            .filter((o) => (o.metadata.labels || {})["kubernetes.io/service-name"] === name)
            .map((o) => ({ ips: (o.endpoints || []).flatMap((e) => e.addresses || []), ports: o.ports })),
        );
      return lists.flatMap(({ ips, ports }) => {
        const p = (ports || []).find((x) => (x.name || "") === (sp.name || ""));
        return p ? ips.map((ip) => ({ ip, port: p.port })) : [];
      });
    }
    /** Where a connection to a port of a Service goes: {pod, port} or {ip, port}; null when nobody is there. */
    behind(svc, port, src = "") {
      const sp = (svc.spec.ports || []).find((p) => p.port === port);
      if (!sp) return null;
      const all = this.endpoints(svc);
      const other = all.length ? [] : this.byHand(svc, sp);
      const n = svc.spec.sessionAffinity === "ClientIP" ? U.hash(src) : this.rr++;
      if (!all.length) return other.length ? other[n % other.length] : null;
      const { pod } = all[n % all.length];
      return { pod, port: this.targetFor(pod, sp.targetPort ?? sp.port) };
    }
    /** The addresses that a Service of the type LoadBalancer has got outside, or null while it waits for one. */
    loadBalancer(svc) {
      if (svc.spec.type !== "LoadBalancer" || this.flavor !== "eks") return null; // nobody gives any here
      const { name } = svc.metadata;
      const host = `a${U.hex(name, 10)}-${U.hash(name) % 9999}.ap-northeast-1.elb.amazonaws.com`;
      return [{ hostname: host }];
    }

    /* ------------------------------------------------------------ HTTP */
    /** HTTP to a port of a pod. from: the pod or {ip} that asks, for the NetworkPolicies between them. */
    hop(from, pod, port, req, asked = req.port) {
      const target = { kind: "pod", cluster: this.name, ns: pod.ns, name: pod.name, owner: pod.owner };
      if (from && !this.open(from, pod, port)) return { error: late(req.host, asked), target };
      return this.podHttp(pod, port, req) || { error: refused(req.host, asked), target };
    }
    serviceHttp(svc, port, req, viaName, from = null) {
      const { name, namespace: ns } = svc.metadata;
      if (name === "kubernetes" && ns === "default" && port === 443) return this.apiHttp(req);
      const fail = {
        error: refused(viaName, req.port),
        target: { kind: "svc", cluster: this.name, ns, name },
      };
      const hit = this.behind(svc, port, req.src);
      if (!hit) return fail;
      if (hit.pod) return this.hop(from, hit.pod, hit.port, req);
      const pod = this.everyPod().find((p) => p.ip === hit.ip);
      if (pod) return this.hop(from, pod, hit.port, req);
      const there = Object.assign({}, req, { host: hit.ip, port: hit.port, name: req.name || req.host });
      return this.world.route(there, { kind: "host", host: "bastion" }) || { error: late(viaName, req.port) };
    }
    podHttp(pod, port, req) {
      if (pod.system) return null;
      const v = this.containerVerdict(pod);
      const target = { kind: "pod", cluster: this.name, ns: pod.ns, name: pod.name, owner: pod.owner };
      const src = req.src || "10.244.0.1";
      const empty = { error: "curl: (52) Empty reply from server", target };
      if (v.containers.some((x) => x.rt && x.rt.box)) {
        const hit = this.socketOf(pod, port, src === "127.0.0.1");
        if (!hit) return null;
        const r = hit.sock.serve ? hit.sock.serve(Object.assign({}, req, { inner: port }), src) : null;
        return r ? Object.assign({ target }, r) : empty;
      }
      const c = v.containers.find((x) => x.state === "running" && x.rt.port === port);
      if (!c) return null;
      const r = IG.runtime.respond(c.meta, req.path, { instance: pod.name });
      if (!r) return empty;
      pod.access.push({
        at: this.world.now(),
        text: `${src} - - [${IG.strftime("%d/%b/%Y:%T %z", this.world.now())}] "${req.method} ${req.path} HTTP/1.1" ${r.status} ${r.body.length} "-" "${req.agent || "curl/8.10.1"}" "-"`,
      });
      if (pod.access.length > 30) pod.access.shift();
      return Object.assign({ target }, r);
    }
    podSelfHttp(from, req) {
      const pod = this.podNamed(from.ns, from.pod);
      return (
        (pod && this.podHttp(pod, req.port, Object.assign({}, req, { src: "127.0.0.1" }))) || {
          error: `curl: (7) Failed to connect to localhost port ${req.port} after 0 ms: Couldn't connect to server`,
        }
      );
    }
    /** A request from a pod (me) in a namespace; null: it goes out of the cluster. */
    inClusterHttp(req, ns, me = null) {
      const { host, port } = req;
      const at = this.placeOf(host, ns, me);
      if (!at) {
        if (!isIp(host) && !host.includes(".")) return { error: nameless(host) };
        return me && isIp(host) && !this.open(me, { ip: host }, port) ? { error: late(host, port) } : null;
      }
      if (at.why) return { error: nameless(host) };
      if (at.alias) {
        const there = Object.assign({}, req, { host: at.alias, name: req.name || host });
        return this.world.route(there, { kind: "host", host: "bastion" }) || { error: nameless(host) };
      }
      return at.pod ? this.hop(me, at.pod, port, req) : this.serviceHttp(at.svc, port, req, host, me);
    }

    /* ------------------------------------------------------------ Ingress and Routes */
    /** The class of an Ingress, or null when there is none of that name. */
    classOf(ing) {
      const name = ing.spec.ingressClassName || (ing.metadata.annotations || {})[CLASS];
      return name ? this.get("IngressClass", null, name) : null;
    }
    /** Is there a controller for this Ingress? */
    isServed(ing) {
      const c = this.classOf(ing);
      const own = this.openshift ? "openshift.io/ingress-to-route" : "traefik.io/ingress-controller";
      return !!c && c.spec.controller === own && (this.openshift || this.proxies().length > 0);
    }
    /** The pods of the Ingress controller that run. */
    proxies() {
      return this.systemPods.filter((p) => p.node && /^traefik-/.test(p.name));
    }
    ingressAt(ing) {
      if (!this.isServed(ing)) return [];
      if (this.openshift) return [{ hostname: `router-default.${this.appsDomain}` }];
      const on = new Set(this.proxies().map((p) => p.node));
      return this.nodes.filter((n) => on.has(n.name)).map((n) => ({ ip: n.ip }));
    }
    /** What an Ingress controller answers to a request that has reached it. */
    ingressHttp(req) {
      const host = String(req.name || req.host).toLowerCase();
      const [path] = req.path.split("?");
      const all = this.list("Ingress").filter((i) => this.isServed(i));
      const rows = all.flatMap((ing) =>
        (ing.spec.rules || []).flatMap((r) =>
          ((r.http || {}).paths || []).map((p) => ({
            ing,
            host: r.host || "",
            path: p.path || "/",
            type: p.pathType,
            to: p.backend,
          })),
        ),
      );
      const wild = (h) => h.startsWith("*.") && host.endsWith(h.slice(1)) && !host.slice(0, 1 - h.length).includes(".");
      const under = (p) => path === p || path.startsWith(p.endsWith("/") ? p : p + "/");
      const fits = (r) =>
        (!r.host || r.host === host || wild(r.host)) &&
        secured(req, r.ing, host) &&
        (r.type === "Exact" ? path === r.path : r.type === "Prefix" ? under(r.path) : path.startsWith(r.path));
      const rank = (r) => (r.host === host ? 2e6 : r.host ? 1e6 : 0) + r.path.length * 2 + (r.type === "Exact" ? 1 : 0);
      const [best] = rows.filter(fits).sort((a, b) => rank(b) - rank(a));
      const last = all.find((i) => i.spec.defaultBackend);
      const hit = best || (last && { ing: last, to: last.spec.defaultBackend });
      const none = this.openshift ? { status: 503, body: UNAVAILABLE } : { status: 404, body: "404 page not found\n" };
      if (!hit) return Object.assign(none, { target: { kind: "ingress", cluster: this.name } });
      const { namespace: ns, name } = hit.ing.metadata;
      const target = { kind: "ingress", cluster: this.name, ns, name };
      const { name: s, port = {} } = hit.to.service || {};
      const svc = s && this.get("Service", ns, s);
      const sp = svc && (svc.spec.ports || []).find((p) => (port.name ? p.name === port.name : p.port === port.number));
      // Traefik leaves out a rule whose Service it does not know
      if (!sp) return Object.assign(none, { target });
      if (!this.endpoints(svc).length && !this.byHand(svc, sp).length)
        return { status: 503, body: this.openshift ? UNAVAILABLE : "no available server\n", target };
      const [proxy] = this.proxies();
      const seen = Object.assign({}, req, { src: proxy ? proxy.ip : "10.244.0.1" });
      const r = this.serviceHttp(svc, sp.port, seen, req.host, proxy || null);
      if (!r.error) return r;
      return /\(28\)/.test(r.error)
        ? { status: 504, body: "Gateway Timeout", target: r.target }
        : { status: 502, body: "Bad Gateway", target: r.target };
    }
    routeHttp(req) {
      const host = req.name || req.host;
      const unavailable = (more) => Object.assign({ status: 503, body: UNAVAILABLE }, more);
      const of = (r) => ({ kind: "route", cluster: this.name, ns: r.metadata.namespace, name: r.metadata.name });
      const under = (p) => !p || p === "/" || req.path === p || req.path.startsWith(p.replace(/\/?$/, "/"));
      const [route] = this.list("Route")
        .filter((r) => r.spec.host === host && under(r.spec.path))
        .sort((a, b) => (b.spec.path || "").length - (a.spec.path || "").length);
      if (!route)
        return this.list("Ingress").length
          ? this.ingressHttp(req)
          : unavailable({ target: { kind: "route", cluster: this.name } });
      const target = of(route);
      const svc = this.get("Service", route.metadata.namespace, route.spec.to.name);
      if (!svc) return unavailable({ target });
      // https to a route without TLS: the router answers with its wildcard certificate, but has no route for it
      if (req.scheme === "https" && !route.spec.tls) return unavailable({ target });
      // plain http to a TLS route: Redirect sends it to https, Allow serves it, None (the default) has no http route
      if (req.scheme === "http" && route.spec.tls) {
        const { termination, insecureEdgeTerminationPolicy: policy } = route.spec.tls;
        if (termination !== "passthrough" && policy === "Redirect")
          return { status: 302, body: "", location: `https://${host}${req.path || "/"}`, target };
        if (termination === "passthrough" || policy !== "Allow") return unavailable({ target });
      }
      const tp = route.spec.port && route.spec.port.targetPort;
      const { ports } = svc.spec;
      const sp =
        (tp !== undefined && ports.find((p) => p.name === tp || p.targetPort === tp || p.port === tp)) || ports[0];
      const r = this.serviceHttp(svc, sp.port, req, req.host);
      return r.error ? unavailable({ target: r.target }) : r;
    }

    /* ------------------------------------------------------------ from outside of the cluster */
    apiHost() {
      return this.server.replace(/^https?:\/\//, "").replace(/:\d+$/, "");
    }
    /** The Service that has got this name from a load balancer. */
    balanced(host) {
      return this.list("Service").find((s) => (this.loadBalancer(s) || []).some((x) => x.hostname === host));
    }
    externalDns(host) {
      if (host.endsWith("." + this.appsDomain)) {
        if (this.openshift) return "10.0.3.50";
        const [proxy] = this.proxies();
        if (proxy) return proxy.hostIP;
      }
      if (host === this.apiHost()) return "10.0.3.10";
      if (/\.elb\.amazonaws\.com$/.test(host) && this.balanced(host)) return `54.${(U.hash(host) % 90) + 100}.12.34`;
      return null;
    }
    /** The pod that listens on a port of a node (hostPort, hostNetwork). */
    onNode(node, port) {
      return this.everyPod().find(
        (p) =>
          p.node === node.name &&
          !OVER.test(this.phaseOf(p)) &&
          this.mainsOf(p).some((c) =>
            (c.ports || []).some((x) => (x.hostPort || (p.spec.hostNetwork && x.containerPort)) === port),
          ),
      );
    }
    externalHttp(req) {
      const { host, port } = req;
      if (this.openshift && host.endsWith("." + this.appsDomain)) return this.routeHttp(req);
      if ((host === this.apiHost() || host === `api.${this.name}.lab.local`) && port === 6443) return this.apiHttp(req);
      const balanced = /\.elb\.amazonaws\.com$/.test(host) && this.balanced(host);
      if (balanced) {
        const r = this.serviceHttp(balanced, port, req, host);
        return r.error ? { error: "curl: (52) Empty reply from server", target: r.target } : r;
      }
      const ip = !this.openshift && host.endsWith("." + this.appsDomain) ? this.externalDns(host) : host;
      const node = this.nodes.find((n) => n.ip === ip);
      if (!node) return null;
      const here = Object.assign({}, req, { src: node.ip });
      const svc = this.list("Service").find((s) => (s.spec.ports || []).some((p) => p.nodePort === port));
      if (svc) {
        const { port: inner } = svc.spec.ports.find((p) => p.nodePort === port);
        return this.serviceHttp(svc, inner, here, host, { ip: node.ip });
      }
      const pod = this.onNode(node, port);
      if (pod && pod.system)
        return /^traefik-/.test(pod.name) ? this.ingressHttp(req) : { error: refused(host, port, 1) };
      if (pod) {
        const c = this.mainsOf(pod).flatMap((x) => x.ports || []);
        const { containerPort = port } = c.find((x) => x.hostPort === port) || {};
        return this.hop({ ip: node.ip }, pod, containerPort, here);
      }
      if (node.host && this.world.hosts[node.host]) return null; // a machine of the lab answers for itself
      return { error: refused(host, port, 1) };
    }
    /** Who answers a TCP connection from outside to a node: as World.peer says it, or null for another address. */
    outside(ip, port) {
      const node = this.nodes.find((n) => n.ip === ip);
      if (!node) return null;
      const svc = this.list("Service").find((s) => (s.spec.ports || []).some((p) => p.nodePort === port));
      const { port: inner } = svc ? svc.spec.ports.find((p) => p.nodePort === port) : { port };
      const hit = svc ? this.behind(svc, inner, ip) : null;
      const pod = hit ? hit.pod : this.onNode(node, port);
      if (!pod || pod.system) return node.host && this.world.hosts[node.host] ? null : { why: "refused", ip };
      const to = hit ? hit.port : port;
      if (!this.open({ ip }, pod, to)) return { why: "timeout", ip };
      const sock = this.podStatus(pod).phase === "Running" && this.socketOf(pod, to);
      return sock ? Object.assign({ ip, src: ip }, sock) : { why: "refused", ip };
    }

    /* ------------------------------------------------------------ the API server */
    /** Who sends a request: the service account of the token that a pod has got, or nobody. */
    callerOf(req) {
      const { headers = {} } = req;
      const key = Object.keys(headers).find((k) => k.toLowerCase() === "authorization");
      if (!key) return { name: "system:anonymous", groups: ["system:unauthenticated"] };
      const [, token = ""] = /^Bearer\s+(\S+)$/i.exec(headers[key]) || [];
      const user = this.openshift && Object.keys(this.users).find((u) => this.tokenOf(u) === token);
      if (user) return this.whoIs(user);
      try {
        const [, body] = token.split(".");
        const { aud, exp, iss, sub } = JSON.parse(U.unb64(body.replace(/-/g, "+").replace(/_/g, "/")));
        const [, , ns, sa] = sub.split(":");
        if (exp * 1000 < this.world.now() || !aud.includes(iss) || !this.get("ServiceAccount", ns, sa)) return null;
        return this.whoIs("", sub);
      } catch (e) {
        return null; // not a token of this cluster
      }
    }
    /** What the API server answers over HTTP. who: kubectl proxy asks as its own user. */
    apiHttp(req, who = this.callerOf(req)) {
      const send = (status, body) => ({
        status,
        body: typeof body === "string" ? body : JSON.stringify(body, null, 2) + "\n",
        type: typeof body === "string" ? "text/plain; charset=utf-8" : "application/json",
        target: { kind: "api", cluster: this.name },
      });
      const no = (code, reason, message, details) =>
        send(
          code,
          Object.assign(
            { kind: "Status", apiVersion: "v1", metadata: {}, status: "Failure", message, reason },
            details ? { details } : {},
            { code },
          ),
        );
      if (!who) return no(401, "Unauthorized", "Unauthorized");
      const r = this.apiAnswer(req.path, who, req.method, req);
      return r.http || (r.code ? no(r.code, r.reason, r.message, r.details) : send(200, r.body));
    }
    /** …/services/web:80/proxy/path and …/pods/web-1/proxy/path: the API server asks there and passes the answer on. */
    throughApi(k, ns, name, path, req) {
      const [, word, port = ""] = /^(?:https?:)?([^:]*)(?::(.*))?$/.exec(name) || ["", name];
      const busy = (message) => ({ code: 503, reason: "ServiceUnavailable", message });
      if (path === null) return { http: { status: 301, body: "", location: `${req.path}/` } };
      let to;
      if (k.kind === "Pod") {
        const pod = this.podNamed(ns, word);
        if (!pod)
          return {
            code: 404,
            reason: "NotFound",
            message: `pods "${word}" not found`,
            details: { name: word, kind: "pods" },
          };
        const [first = { containerPort: 80 }] = this.mainsOf(pod).flatMap((c) => c.ports || []);
        to = { pod, port: port ? this.targetFor(pod, port) : first.containerPort };
      } else {
        const svc = this.get("Service", ns, word);
        const ports = svc ? svc.spec.ports || [] : [];
        const number = /^\d+$/.test(port);
        if (svc && number && !ports.some((p) => p.port === Number(port)))
          return busy(`no service port ${port} found for service "${word}"`);
        const sp = port ? ports.find((p) => (number ? p.port === Number(port) : p.name === port)) : ports[0];
        to = sp && this.behind(svc, sp.port);
        if (!to || !to.pod) return busy(`no endpoints available for service "${word}"`);
      }
      const r = this.podHttp(to.pod, to.port, Object.assign({}, req, { path, src: "10.244.0.1" }));
      if (r && !r.error) return { http: r };
      return busy(
        `error trying to reach service: ${r ? "EOF" : `dial tcp ${to.pod.ip}:${to.port}: connect: connection refused`}`,
      );
    }
    /** What the API server says to somebody (whoIs) who reads a path: {body} (a text or an object), or {code, reason,
     * message, details}, or {http} when the answer comes from a pod. */
    apiAnswer(path, who, method = "GET", req = { path, method, host: this.apiHost(), port: 6443 }) {
      const [url, query = ""] = path.split("?");
      const lost = {
        code: 404,
        reason: "NotFound",
        message: "the server could not find the requested resource",
        details: {},
      };
      const lets = (what) => this.may(who, what);
      const stopped = (message, details) => ({ code: 403, reason: "Forbidden", message, details });
      const words = url.split("/").filter(Boolean);
      const [root] = words;
      const [group, version] = root === "api" ? ["", words[1]] : [words[1] || "", words[2]];
      const rest = words.slice(root === "api" ? 2 : 3);
      if (!/^apis?$/.test(root || "") || !rest.length) {
        if (!PUBLIC.test(url) && !lets({ verb: "get", url }))
          return stopped(`forbidden: User "${who.name}" cannot get path "${url}"`, {});
        if (/^\/(healthz|livez|readyz)/.test(url)) return { body: "ok" };
        if (url === "/version") return { body: this.versionInfo() };
        const groups = [
          ...new Set(
            Object.values(KINDS)
              .filter((k) => k.group && (!k.openshift || this.openshift))
              .map((k) => k.api),
          ),
        ];
        if (url === "/api") return { body: { kind: "APIVersions", versions: ["v1"] } };
        if (url === "/apis")
          return {
            body: {
              kind: "APIGroupList",
              apiVersion: "v1",
              groups: groups.map((api) => {
                const v = { groupVersion: api, version: api.split("/")[1] };
                return { name: api.split("/")[0], versions: [v], preferredVersion: v };
              }),
            },
          };
        if (!/^apis?$/.test(root || ""))
          return url === "/"
            ? { body: { paths: ["/api", "/api/v1", "/apis", "/healthz", "/livez", "/readyz", "/version"] } }
            : lost;
        const api = root === "api" ? "v1" : `${group}/${version}`;
        const kinds = Object.values(KINDS).filter((k) => k.api === api && (!k.openshift || this.openshift));
        if (!kinds.length) return lost;
        return {
          body: {
            kind: "APIResourceList",
            apiVersion: "v1",
            groupVersion: api,
            resources: kinds.map((k) => ({
              name: k.plural,
              singularName: k.singular,
              namespaced: k.ns,
              kind: k.kind,
              verbs: ["create", "delete", "deletecollection", "get", "list", "patch", "update", "watch"],
            })),
          },
        };
      }
      let ns = null;
      if (rest[0] === "namespaces" && rest.length > 2) [, ns] = rest.splice(0, 2);
      const [plural, name, sub] = rest;
      const k = PLURALS[plural];
      if (!k || k.group !== group || k.version !== version || (k.openshift && !this.openshift)) return lost;
      const verb =
        { POST: "create", PUT: "update", PATCH: "patch", DELETE: "delete" }[method] || (name ? "get" : "list");
      const resource = sub ? `${plural}/${sub}` : plural;
      const what = name ? `${k.full} "${name}"` : k.full;
      const details = Object.assign(name ? { name } : {}, group ? { group } : {}, { kind: plural });
      if (!lets({ verb, group, resource, name, ns }))
        return stopped(
          `${what} is forbidden: User "${who.name}" cannot ${verb} resource "${resource}" in API group "${group}" ${ns ? `in the namespace "${ns}"` : "at the cluster scope"}`,
          details,
        );
      if (sub === "proxy" && /^(Pod|Service)$/.test(k.kind)) {
        const [, more] = /\/proxy(\/.*)?$/.exec(path) || [];
        return this.throughApi(k, ns, name, more === undefined ? null : more, req);
      }
      if (method !== "GET")
        return {
          code: 405,
          reason: "MethodNotAllowed",
          message: "the lab's API server only reads over HTTP: use kubectl to change something",
          details,
        };
      if (!name) {
        const [, wanted] = /(?:^|&)labelSelector=([^&]*)/.exec(query) || [];
        const labels = Object.fromEntries(
          decodeURIComponent(wanted || "")
            .split(",")
            .filter(Boolean)
            .map((x) => x.split(/==?/)),
        );
        const items = this.every(k.kind, ns)
          .filter((o) => Object.entries(labels).every(([l, v]) => (o.metadata.labels || {})[l] === v))
          .map(({ apiVersion, kind, ...more }) => more);
        return {
          body: {
            kind: k.kind + "List",
            apiVersion: k.api,
            metadata: { resourceVersion: String(1000 + this.seq * 7) },
            items,
          },
        };
      }
      const o = this.object(k.kind, ns, name);
      if (!o) return { code: 404, reason: "NotFound", message: `${what} not found`, details };
      if (sub === "log" && k.kind === "Pod") {
        const pod = this.podNamed(ns, name);
        const { lines = [], error } = this.podLogs(pod);
        if (error) return { code: 400, reason: "BadRequest", message: error.replace(/^Error.*?: /, "") };
        return { body: lines.map((l) => l.text).join("") };
      }
      return { body: o };
    }
    versionInfo() {
      const [, major, minor] = /^v(\d+)\.(\d+)/.exec(this.version) || [];
      return {
        major,
        minor,
        emulationMajor: major,
        emulationMinor: minor,
        minCompatibilityMajor: major,
        minCompatibilityMinor: String(Number(minor) - 1),
        gitVersion: this.version,
        gitCommit: this.version === "v1.37.4" ? "f1f5c455cad34a306c94bf844cc68f5feb1ee861" : U.hex(this.version, 40),
        gitTreeState: "clean",
        buildDate: "2026-12-08T22:12:35Z",
        goVersion: "go1.26.11",
        compiler: "gc",
        platform: "linux/amd64",
      };
    }
  };
  /** May an https request go to this Ingress? Only when its section tls names the host. */
  function secured(req, ing, host) {
    if (req.scheme !== "https") return true;
    return (ing.spec.tls || []).some((t) => !(t.hosts || []).length || t.hosts.includes(host));
  }
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
