/* promtool: Prometheus's own command line (queries against the lab's Prometheus, rule and config
 * checks). The server itself is sim/monitor.js; its HTTP API is reached through World.http like curl. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const U = IG.util;
  const ok = (stdout) => ({ stdout, stderr: "", code: 0 });
  const fail = (stderr, code = 1) => ({ stdout: "", stderr: stderr.endsWith("\n") ? stderr : stderr + "\n", code });
  const USAGE = `usage: promtool [<flags>] <command> [<args> ...]

Tooling for the Prometheus monitoring system.

Commands:
  check config <config-files>...
  check rules <rule-files>...
  query instant [<flags>] <server> <expr>
  query range [<flags>] <server> <expr>
  query series --match=MATCH <server>
  query labels <server> <name>
`;
  const labelText = (m) => {
    const name = m.__name__ || "";
    const ls = Object.keys(m)
      .filter((k) => k !== "__name__")
      .sort()
      .map((k) => `${k}=${JSON.stringify(m[k])}`)
      .join(", ");
    return ls || !name ? `${name}{${ls}}` : name;
  };
  function api(ctx, server, path, params) {
    const base = (/^\w+:\/\//.test(server) ? server : "http://" + server).replace(/\/+$/, "");
    const qs = Object.entries(params)
      .flatMap(([k, v]) => [].concat(v).map((x) => `${encodeURIComponent(k)}=${encodeURIComponent(x)}`))
      .join("&");
    const r = ctx.world.http(`${base}${path}?${qs}`, ctx.from, { method: "GET" });
    if (r.error) {
      const host = base.replace(/^\w+:\/\//, "");
      return { err: `query error: Get "${base}${path}": dial tcp ${host}: connect: connection refused` };
    }
    let body;
    try {
      body = JSON.parse(r.body);
    } catch (e) {
      return { err: `query error: ${r.status} ${r.body.slice(0, 80).trim()}` };
    }
    if (body.status !== "success") return { err: `query error: ${body.error}` };
    return { data: body.data };
  }
  function when(v, now) {
    if (v === undefined || v === true) return now;
    if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    const d = Date.parse(v);
    return Number.isNaN(d) ? null : d / 1000;
  }
  function query(argv, ctx) {
    const a = U.args(argv.slice(1), ["time", "start", "end", "step", "match", "o", "format"]);
    const verb = argv[0];
    const fmt = U.first(a.flags.o || a.flags.format) || "promql";
    if (fmt !== "promql" && fmt !== "json")
      return fail(`promtool: error: enum value must be one of json,promql, got '${fmt}', try --help`);
    const out = (data, text) =>
      ok(fmt === "json" ? JSON.stringify(data.result !== undefined ? data.result : data) + "\n" : text);
    const now = ctx.world.now() / 1000;
    const [server, expr] = a.pos;
    if (verb === "instant") {
      if (!server || expr === undefined)
        return fail(`promtool: error: required argument '${server ? "expr" : "server"}' not provided, try --help`);
      const t = when(U.first(a.flags.time), now);
      if (t === null) return fail(`error parsing evaluation time: cannot parse "${a.flags.time}" to a valid timestamp`);
      const r = api(ctx, server, "/api/v1/query", { query: expr, time: String(t) });
      if (r.err) return fail(r.err);
      const d = r.data;
      if (d.resultType === "scalar") return out(d, `scalar: ${d.result[1]} @[${d.result[0]}]\n`);
      if (d.resultType === "string") return out(d, `string: ${d.result[1]} @[${d.result[0]}]\n`);
      if (d.resultType === "matrix")
        return out(
          d,
          d.result
            .map((s) => `${labelText(s.metric)} =>\n${s.values.map(([pt, v]) => `${v} @[${pt}]`).join("\n")}`)
            .join("\n") + (d.result.length ? "\n" : ""),
        );
      return out(d, d.result.map((s) => `${labelText(s.metric)} => ${s.value[1]} @[${s.value[0]}]\n`).join(""));
    }
    if (verb === "range") {
      if (!server || expr === undefined)
        return fail(`promtool: error: required argument '${server ? "expr" : "server"}' not provided, try --help`);
      const end = when(U.first(a.flags.end), now);
      const start = when(U.first(a.flags.start), end - 300);
      if (start === null || end === null) return fail("error parsing start or end time");
      const step = U.first(a.flags.step) || String(Math.max(1, Math.round((end - start) / 250)));
      const r = api(ctx, server, "/api/v1/query_range", { query: expr, start: String(start), end: String(end), step });
      if (r.err) return fail(r.err);
      return out(
        r.data,
        r.data.result
          .map((s) => `${labelText(s.metric)} =>\n${s.values.map(([pt, v]) => `${v} @[${pt}]`).join("\n")}`)
          .join("\n") + (r.data.result.length ? "\n" : ""),
      );
    }
    if (verb === "series") {
      const m = [].concat(a.flags.match || []).filter((x) => x !== true);
      if (!server) return fail("promtool: error: required argument 'server' not provided, try --help");
      if (!m.length) return fail("promtool: error: required flag --match not provided, try --help");
      const r = api(ctx, server, "/api/v1/series", { "match[]": m });
      if (r.err) return fail(r.err);
      return out(r.data, r.data.map((x) => labelText(x)).join("\n") + (r.data.length ? "\n" : ""));
    }
    if (verb === "labels") {
      if (!server || !expr)
        return fail(`promtool: error: required argument '${server ? "name" : "server"}' not provided, try --help`);
      const r = api(ctx, server, `/api/v1/label/${encodeURIComponent(expr)}/values`, {});
      if (r.err) return fail(r.err);
      return out(r.data, r.data.join("\n") + (r.data.length ? "\n" : ""));
    }
    return fail(`promtool: error: expected command but got "${verb || ""}", try --help`);
  }
  // promtool check rules: every group's rules need a name and an expression that parses
  function checkRules(files, ctx) {
    let out = "",
      bad = false;
    for (const f of files) {
      out += `Checking ${f}\n`;
      const p = ctx.resolve(f);
      const text = ctx.vfs.read(p);
      if (text === null || text === undefined) {
        out += `  FAILED:\n${f}: open ${f}: no such file or directory\n\n`;
        bad = true;
        continue;
      }
      let doc;
      try {
        doc = IG.yaml.parse(text) || {};
      } catch (e) {
        out += `  FAILED:\n${f}: yaml: ${e.message}\n\n`;
        bad = true;
        continue;
      }
      const errs = [];
      let n = 0;
      const groups = Array.isArray(doc.groups) ? doc.groups : [];
      if (doc && Object.keys(doc).some((k) => k !== "groups"))
        errs.push(
          `${f}: yaml: unmarshal errors:\n  field ${Object.keys(doc).find((k) => k !== "groups")} not found in type rulefmt.RuleGroups`,
        );
      const seen = new Set();
      groups.forEach((g) => {
        if (!g || !g.name) return errs.push(`${f}: 0:0: groupname must not be empty`);
        if (seen.has(g.name)) errs.push(`${f}: 0:0: ${g.name}: repeated in the same file`);
        seen.add(g.name);
        (Array.isArray(g.rules) ? g.rules : []).forEach((r, i) => {
          n++;
          const name = (r && (r.alert || r.record)) || "";
          if (!r || (!r.alert && !r.record))
            return errs.push(`${f}: group "${g.name}", rule ${i + 1}, "": one of 'record' or 'alert' must be set`);
          if (r.expr === undefined || r.expr === null || r.expr === "")
            return errs.push(`${f}: group "${g.name}", rule ${i + 1}, "${name}": field 'expr' must be set in rule`);
          try {
            IG.promql.parse(String(r.expr));
          } catch (e) {
            errs.push(`${f}: group "${g.name}", rule ${i + 1}, "${name}": could not parse expression: ${e.message}`);
          }
          if (r.for !== undefined && !IG.promql.duration(String(r.for)))
            errs.push(`${f}: group "${g.name}", rule ${i + 1}, "${name}": not a valid duration string: "${r.for}"`);
          if (r.record && (r.for !== undefined || r.annotations))
            errs.push(`${f}: group "${g.name}", rule ${i + 1}, "${name}": invalid field 'for' in recording rule`);
        });
      });
      if (errs.length) {
        out += `  FAILED:\n${errs.join("\n")}\n\n`;
        bad = true;
      } else out += `  SUCCESS: ${n} rules found\n\n`;
    }
    return bad ? { stdout: "", stderr: out, code: 1 } : ok(out);
  }
  function checkConfig(files, ctx) {
    let out = "",
      bad = false;
    for (const f of files) {
      out += `Checking ${f}\n`;
      const text = ctx.vfs.read(ctx.resolve(f));
      if (text === null || text === undefined) {
        out += `  FAILED: open ${f}: no such file or directory\n\n`;
        bad = true;
        continue;
      }
      let doc;
      try {
        doc = IG.yaml.parse(text) || {};
      } catch (e) {
        out += `  FAILED: parsing YAML file ${f}: ${e.message}\n\n`;
        bad = true;
        continue;
      }
      const known = ["global", "alerting", "rule_files", "scrape_configs", "remote_write", "remote_read", "storage"];
      const extra = Object.keys(doc).find((k) => !known.includes(k));
      if (extra) {
        out += `  FAILED: parsing YAML file ${f}: yaml: unmarshal errors:\n  field ${extra} not found in type config.plain\n\n`;
        bad = true;
        continue;
      }
      const jobs = new Set();
      const errs = [];
      for (const s of doc.scrape_configs || []) {
        if (!s || !s.job_name) errs.push("job_name is empty");
        else if (jobs.has(s.job_name)) errs.push(`found multiple scrape configs with job name "${s.job_name}"`);
        else jobs.add(s.job_name);
        for (const sc of (s && s.static_configs) || [])
          for (const t of sc.targets || [])
            if (!/^[\w.-]+:\d+$/.test(String(t))) errs.push(`"${t}" is not a valid hostname`);
      }
      if (errs.length) {
        out += `  FAILED: parsing YAML file ${f}: ${errs[0]}\n\n`;
        bad = true;
        continue;
      }
      out += ` SUCCESS: ${f} is valid prometheus config file syntax\n`;
      const rules = doc.rule_files || [];
      const dir = f.includes("/") ? f.replace(/\/[^/]*$/, "/") : "";
      const files2 = rules.flatMap((r) => {
        const pat = String(r).startsWith("/") ? String(r) : dir + r;
        if (!/[*?]/.test(pat)) return [pat];
        const d = pat.includes("/") ? pat.replace(/\/[^/]*$/, "") || "/" : ".";
        const re = new RegExp(
          "^" +
            pat
              .replace(/.*\//, "")
              .replace(/[.+^${}()|[\]\\]/g, "\\$&")
              .replace(/\*/g, ".*")
              .replace(/\?/g, ".") +
            "$",
        );
        return ctx.vfs
          .children(ctx.resolve(d))
          .map((x) => x.name)
          .filter((n) => re.test(n))
          .sort()
          .map((n) => (d === "." ? n : `${d}/${n}`));
      });
      if (files2.length) {
        out += "\n";
        const r = checkRules(files2, ctx);
        out += r.stdout || r.stderr;
        if (r.code) bad = true;
      } else out += "\n";
    }
    return bad ? { stdout: "", stderr: out, code: 1 } : ok(out);
  }
  C.promtool = (argv, ctx) => {
    if (ctx.pod || ctx.container) return { stdout: "", stderr: "sh: promtool: not found\n", code: 127 };
    const [verb, sub] = argv;
    if (!verb || verb === "--help" || verb === "-h" || verb === "help")
      return verb
        ? ok(USAGE)
        : fail(USAGE.trimEnd() + "\n\npromtool: error: expected command but got none, try --help");
    if (verb === "--version" || verb === "version")
      return ok(
        "promtool, version 3.5.0 (branch: HEAD, revision: 8be3a9560fbdd18a94dedec4b747c35178177202)\n  build user:       root@4451b64cb451\n  go version:       go1.24.5\n  platform:         linux/amd64\n",
      );
    if (verb === "query") return query(argv.slice(1), ctx);
    if (verb === "check") {
      const files = argv.slice(2).filter((x) => !x.startsWith("-"));
      if (sub !== "rules" && sub !== "config")
        return fail(`promtool: error: expected command but got "${sub || ""}", try --help`);
      if (!files.length)
        return fail(
          `promtool: error: required argument '${sub === "rules" ? "rule-files" : "config-files"}' not provided, try --help`,
        );
      return sub === "rules" ? checkRules(files, ctx) : checkConfig(files, ctx);
    }
    return fail(`promtool: error: expected command but got "${verb}", try --help`);
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
