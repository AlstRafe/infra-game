/* dig, nslookup (BIND's, and the small one of busybox) and host. They ask the DNS server that /etc/resolv.conf names
 * and know nothing of /etc/hosts. In a pod that is the cluster's own DNS with its search list. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const U = IG.util;
  const TYPES = /^(A|AAAA|CNAME|MX|NS|PTR|SOA|SRV|TXT|ANY)$/i;
  const isIp = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s);
  const backwards = (ip) => ip.split(".").reverse().join(".") + ".in-addr.arpa";
  const dot = (name) => name.replace(/\.?$/, ".");
  const bare = (name) => name.replace(/\.$/, "");
  const NO_ANSWER = ";; connection timed out; no servers could be reached\n";

  /** /etc/resolv.conf: {server, search, ndots}. */
  function conf(ctx) {
    const text = ctx.vfs.read("/etc/resolv.conf") || "";
    const [, server] = /^\s*nameserver\s+(\S+)/m.exec(text) || [];
    const [, search = ""] = /^\s*search\s+(.*)$/m.exec(text) || [];
    const [, ndots = "1"] = /^\s*options\b.*\bndots:(\d+)/m.exec(text) || [];
    return {
      server: server || (ctx.host.os === "ubuntu" ? "127.0.0.53" : "10.0.0.2"),
      search: search.split(/\s+/).filter(Boolean),
      ndots: Number(ndots),
    };
  }
  /** One question to the server: {status, own (it answers for its own zone), rr: [[name, type, data]]}, or null: silence.
   * A name is asked as it stands, without the search list. */
  function ask(ctx, name, type, server) {
    const { world: w, from } = ctx;
    const n = bare(name).toLowerCase();
    if (!/^(10\.|127\.|172\.|192\.168\.)/.test(server)) return null;
    const cl = from.kind === "pod" ? w.clusters[from.cluster] : null;
    if (cl) {
      const me = cl.podNamed(from.ns, from.pod);
      if (me && !cl.asksDns(me)) return null;
      const known = cl.records(n, type);
      if (known) return Object.assign({ own: true }, known);
    }
    const [, ip] = /^([\d.]+)\.in-addr\.arpa$/.exec(n) || [];
    const answer = (rr) => ({ status: "NOERROR", own: false, rr });
    if (ip) {
      const back = pointer(ctx, ip.split(".").reverse().join("."));
      if (!back) return { status: "NXDOMAIN", own: false, rr: [] };
      return answer(type === "PTR" || type === "ANY" ? [[n, "PTR", dot(back)]] : []);
    }
    // Docker's own DNS knows the containers of a shared network
    const box = from.kind === "container" && w.docker ? w.docker.byName(from.container) : null;
    const at = (box && w.docker.addressFor(box, n)) || w.resolveName(n, { kind: "dns" });
    if (!at) return { status: "NXDOMAIN", own: false, rr: [] };
    return answer(type === "A" || type === "ANY" ? [[n, "A", at]] : []);
  }
  /** The name of an address outside of a cluster. */
  function pointer(ctx, ip) {
    const { world: w, from } = ctx;
    if (from.kind === "container" && w.docker) {
      const c = w.docker.byIp(ip);
      const net = c && w.docker.netsOf(c).find((x) => w.docker.ipOf(c, x) === ip);
      if (net && net !== "bridge") return `${c.name}.${net}`;
    }
    const h = Object.values(w.hosts).find((x) => x.ip === ip);
    return h ? `${h.name}.lab.local` : "";
  }
  /** The names that a name may mean: with the search list first when it has few dots. */
  function meant(name, { search, ndots }) {
    if (name.endsWith(".")) return [bare(name)];
    const more = search.map((d) => `${name}.${bare(d)}`);
    return name.split(".").length > ndots ? [name, ...more] : [...more, name];
  }
  /** Asks for a name in every domain until one knows it: {q (the question), a (the answer)}. */
  function find(ctx, name, type, how) {
    let last = null;
    for (const q of meant(name, how)) {
      const a = ask(ctx, q, type, how.server);
      if (!a) return { q, a };
      last = { q, a };
      if (a.status === "NOERROR") return last;
    }
    return { q: name, a: last.a };
  }

  /** Does the answer hold something under the name that was asked for? */
  const answers = (a, q) => a.rr.some(([n]) => n === bare(q).toLowerCase());

  /* ================================================================ dig */
  /** dig says the version of its package. */
  function versionOf({ inside, host }) {
    if (host.os === "rhel") return "9.16.23-RH";
    const { name, applets } = inside ? inside.system : { name: "Ubuntu", applets: null };
    return applets ? "9.18.35" : name === "Debian" ? "9.18.28-1~deb12u2-Debian" : "9.18.28-0ubuntu0.22.04.1-Ubuntu";
  }
  /** White space from column `from` to column `to`, as the tools of BIND write it. */
  function gap(from, to) {
    to = Math.max(to, from + 1);
    const tabs = Math.floor(to / 8) - Math.floor(from / 8);
    return tabs ? "\t".repeat(tabs) + " ".repeat(to % 8) : " ".repeat(to - from);
  }
  function row(cells, columns) {
    let out = "";
    let at = 0;
    cells.forEach((c, i) => {
      if (i) {
        out += gap(at, columns[i - 1]);
        at = Math.max(columns[i - 1], at + 1);
      }
      out += c;
      at += c.length;
    });
    return out + "\n";
  }
  const wire = (name) => bare(name).length + 2;
  const sizeOf = (type, data) => {
    const w = data.split(" ");
    if (type === "A") return 4;
    if (type === "SRV") return 6 + wire(w[3]);
    if (type === "SOA") return wire(w[0]) + wire(w[1]) + 20;
    return wire(data);
  };
  const USAGE = `Usage:  dig [@global-server] [domain] [q-type] [q-class] {q-opt}
            {global-d-opt} host [@local-server] {local-d-opt}
            [ host [@local-server] {local-d-opt} [...]]

Use "dig -h" (or "dig -h | more") for complete list of options
`;
  // what is shown of an answer (+noall switches everything off), and other words that dig knows
  const SHOWN = ["comments", "question", "answer", "authority", "additional", "stats"];
  const OTHER =
    /^(aa(flag|only)|ad(flag)?|badcookie|besteffort|bufsize|cd(flag)?|class|cookie|crypto|defname|dnssec|do|edns|fail|header-only|identify|idn(in|out)|ignore|keep(alive|open)|mapped|ndots|nsid|onesoa|opcode|padding|qr|rd(flag)?|rec(urse)?|rrcomments|showbadcookie|showsearch|split|sit|subnet|tcp|tcflag|ttl(id|units)|unknownformat|vc|zflag)$/;
  const LATER = /^(expandaaaa|https?|multiline|nssearch|short|tls|topdown|trace|yaml)$/;

  function digOnce(ctx, q, show, greeting) {
    const { f } = q;
    const c = conf(ctx);
    const server = q.ip || c.server;
    const { q: name, a } = f.search
      ? find(ctx, q.name, q.type, Object.assign({}, c, { server }))
      : { q: q.name, a: ask(ctx, q.name, q.type, server) };
    if (!a) {
      ctx.shell.pass(q.tries * q.time * 1000);
      const lost = `;; communications error to ${server}#53: timed out\n`.repeat(q.tries);
      return { text: `${lost}${show.short ? "" : greeting}\n;; no servers could be reached\n`, code: 9 };
    }
    if (show.short) return { text: a.rr.map(([, , data]) => data + "\n").join(""), code: 0 };
    const cells = ([n, type, data]) => [dot(n), f.ttlid ? (a.own ? "5" : "30") : "", f.class ? "IN" : "", type, data];
    const line = (r) => row(cells(r).filter(Boolean), [24, 32, 40, 48]);
    const soa = a.soa && !a.rr.length ? [a.soa] : [];
    const extra = a.extra || [];
    let out = greeting;
    if (f.comments) {
      const warning =
        ";; WARNING: .local is reserved for Multicast DNS\n;; You are currently testing what happens when an mDNS query is leaked to DNS\n";
      out += `;; Got answer:\n${/\.local\.?$/.test(name) ? warning : ""}`;
      out += `;; ->>HEADER<<- opcode: QUERY, status: ${a.status}, id: ${10000 + (U.hash(name + q.type) % 50000)}\n`;
      out += `;; flags: qr ${a.own ? "aa rd" : "rd ra"}; QUERY: 1, ANSWER: ${a.rr.length}, AUTHORITY: ${soa.length}, ADDITIONAL: ${1 + extra.length}\n`;
      if (a.own) out += ";; WARNING: recursion requested but not available\n";
      out += `\n;; OPT PSEUDOSECTION:\n; EDNS: version: 0, flags:; udp: ${server === "127.0.0.53" ? 65494 : 1232}\n`;
    }
    const section = (key, rows) => {
      if (!f[key] || !rows) return;
      out += f.comments ? `;; ${key.toUpperCase()} SECTION:\n${rows}\n` : rows;
    };
    section("question", row([";" + dot(name), "IN", q.type], [32, 40]));
    section("answer", a.rr.map(line).join(""));
    section("authority", soa.map(line).join(""));
    section("additional", extra.map(line).join(""));
    if (f.stats) {
      // the cluster's DNS writes every name in full, others only once
      const size = [...a.rr, ...soa, ...extra].reduce(
        (sum, [n, type, data]) => sum + (a.own ? wire(n) : 2) + 10 + sizeOf(type, data),
        12 + wire(name) + 4 + 11,
      );
      out += `;; Query time: ${U.hash(name) % 3} msec\n;; SERVER: ${server}#53(${server}) (UDP)\n;; WHEN: ${IG.strftime("%a %b %d %T UTC %Y", ctx.world.now())}\n;; MSG SIZE  rcvd: ${size}\n\n`;
    }
    return { text: out, code: 0 };
  }
  C.dig = (argv, ctx) => {
    const f = Object.fromEntries([...SHOWN, "ttlid", "class"].map((s) => [s, true]));
    const base = { name: "", server: "", ip: "", type: "", f, time: 5, tries: 3 };
    const show = { short: false, cmd: true }; // these two hold for all names, wherever they stand
    const asked = [];
    const fail = (stderr, code) => ({ stdout: "", stderr, code });
    const add = (more) => asked.push(Object.assign({}, base, more));
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      const q = asked[asked.length - 1] || base; // an option after a name belongs to it
      const [, no, word, value] = /^\+(no)?([a-z-]+)(?:=(.*))?$/.exec(a) || [];
      if (a[0] === "+") {
        q.f = Object.assign({}, q.f);
        if (word === "short" || word === "cmd") show[word] = !no;
        else if (word === "all") {
          for (const s of SHOWN) q.f[s] = !no;
          show.cmd = !no;
        } else if (SHOWN.includes(word) || word === "search" || word === "ttlid" || word === "class") q.f[word] = !no;
        else if (word === "time" || word === "timeout") q.time = Math.max(1, Number(value) || 1);
        else if (word === "tries") q.tries = Math.max(1, Number(value) || 1);
        else if (word === "retry") q.tries = 1 + (Number(value) || 0);
        else if (LATER.test(word))
          return fail(IG.t("ℹ {0} はこのシミュレータでは未対応です。", [`dig ${a}`]) + "\n", 1);
        else if (!OTHER.test(word)) return fail(`Invalid option: ${a}\n${USAGE}`, 1);
      } else if (a[0] === "@") {
        q.server = a.slice(1);
        q.ip = isIp(q.server) ? q.server : ctx.world.resolveName(q.server, ctx.from);
        if (!q.ip) return fail(`dig: couldn't get address for '${q.server}': not found\n`, 10);
      } else if (a === "-x") {
        const ip = argv[++i] || "";
        add({ name: isIp(ip) ? backwards(ip) : ip, type: "PTR" });
      } else if (a === "-q") add({ name: argv[++i] || "" });
      else if (a === "-t") q.type = (argv[++i] || "").toUpperCase();
      else if (a === "-v") return { stdout: `DiG ${versionOf(ctx)}\n`, stderr: "", code: 0 };
      else if (a === "-h") return USAGE;
      else if (/^-[pbcky]$/.test(a) && i < argv.length - 1) i++;
      else if (a[0] === "-" && !/^-[46imru]+$/.test(a)) return fail(`Invalid option: ${a}\n${USAGE}`, 1);
      else if (TYPES.test(a)) q.type = a.toUpperCase();
      else if (a[0] !== "-" && !/^(IN|CH|HS)$/i.test(a)) add({ name: a });
    }
    if (!asked.length) add({ name: ".", type: base.type || "NS" });
    const found = asked.find((q) => q.server) ? "; (1 server found)\n" : "";
    const greeting = show.cmd
      ? `\n; <<>> DiG ${versionOf(ctx)} <<>> ${argv.join(" ")}\n${found};; global options: +cmd\n`
      : "";
    const done = asked.map((q, i) =>
      digOnce(ctx, Object.assign({}, q, { type: q.type || "A" }), show, i ? "" : greeting),
    );
    return { stdout: done.map((d) => d.text).join(""), stderr: "", code: Math.max(...done.map((d) => d.code)) };
  };

  /* ================================================================ nslookup */
  /** The lines of an answer. end: what follows a name (BIND writes the last dot, busybox does not). */
  function told(rr, end) {
    const name = (s) => bare(s) + end;
    return rr
      .map(([n, type, data]) => {
        const w = data.split(" ");
        const of = {
          A: () => `Name:\t${n}\nAddress: ${data}`,
          CNAME: () => `${n}\tcanonical name = ${name(data)}`,
          PTR: () => `${n}\tname = ${name(data)}`,
          NS: () => `${n}\tnameserver = ${name(data)}`,
          SRV: () => `${n}\tservice = ${w.slice(0, 3).join(" ")} ${name(w[3])}`,
          SOA: () =>
            `${n}\n\torigin = ${bare(w[0])}\n\tmail addr = ${bare(w[1])}\n\tserial = ${w[2]}\n\trefresh = ${w[3]}\n\tretry = ${w[4]}\n\texpire = ${w[5]}\n\tminimum = ${w[6]}`,
        }[type];
        return (of ? of() : `${n}\t${type.toLowerCase()} = ${data}`) + "\n";
      })
      .join("");
  }
  /** Reads the words of nslookup: {type, pos, wrong}. */
  function lookupWords(argv) {
    const out = { type: "", pos: [], wrong: "", debug: false };
    for (const a of argv) {
      const [, , type] = /^-(ty(?:pe)?|q(?:uery(?:type)?)?)=(.*)$/i.exec(a) || [];
      if (type !== undefined) out.type = type.toUpperCase();
      else if (a === "-debug") out.debug = true;
      else if (a[0] === "-" && a !== "-") out.wrong = a;
      else out.pos.push(a);
    }
    return out;
  }
  C.nslookup = (argv, ctx) => {
    const { type, pos, wrong } = lookupWords(argv);
    if (IG.isBusybox(ctx) && !ctx.vfs.exists("/usr/bin/dig")) return small(argv, ctx);
    const [name, given] = pos;
    if (!name || name === "-")
      return {
        stdout: "",
        stderr: IG.t("ℹ 対話モードは未対応です。nslookup <名前> の形で使ってください。\n"),
        code: 1,
      };
    const strange = wrong && !/^-(nodebug|port=.*|timeout=.*|retry=.*|(no)?(recurse|vc|search))$/.test(wrong);
    const known = !type || TYPES.test(type);
    const note = `${strange ? `*** Invalid option: ${wrong.slice(1)}\n` : ""}${known ? "" : `unknown query type: ${type.toLowerCase()}\n`}`;
    const how = conf(ctx);
    if (given) {
      const ip = isIp(given) ? given : ctx.world.resolveName(given, ctx.from);
      if (!ip) return { stdout: `nslookup: couldn't get address for '${given}': not found\n`, stderr: "", code: 10 };
      how.server = ip;
    }
    const back = isIp(name);
    const { q, a } = back
      ? { q: backwards(name), a: ask(ctx, backwards(name), "PTR", how.server) }
      : find(ctx, name, known && type ? type : "A", how);
    if (!a) {
      ctx.shell.pass(15000);
      return { stdout: note + NO_ANSWER + "\n\n", stderr: "", code: 1 };
    }
    const head = back ? note : `${note}Server:\t\t${given || how.server}\nAddress:\t${how.server}#53\n\n`;
    if (a.status !== "NOERROR")
      return { stdout: `${head}** server can't find ${back ? q : name}: ${a.status}\n\n`, stderr: "", code: 1 };
    if (!answers(a, q)) return `${head}*** Can't find ${name}: No answer\n\n`;
    const own = a.own ? "" : "Non-authoritative answer:\n";
    const more = back && !a.own ? "Authoritative answers can be found from:\n\n" : "";
    return `${head}${own}${told(a.rr, ".")}\n${more}`;
  };
  /* The one of busybox asks for IPv4 and IPv6 at once and in every domain of the search list; a name with a dot is only
   * asked for as it stands. One "no such name" among the answers is enough for exit code 1. */
  function small(argv, ctx) {
    const { type, pos, wrong } = lookupWords(argv);
    const [name, given] = pos;
    if (!name || wrong || pos.length > 2)
      return {
        stdout: "",
        stderr:
          "BusyBox v1.36.1 (2023-05-18 22:34:17 UTC) multi-call binary.\n\nUsage: nslookup [-type=QUERY_TYPE] [-debug] HOST [DNS_SERVER]\n\nQuery DNS about HOST\n\nQUERY_TYPE: soa,ns,a,aaaa,cname,mx,txt,ptr,srv,any\n",
        code: 1,
      };
    if (type && !TYPES.test(type))
      return { stdout: "", stderr: `nslookup: invalid query type "${type.toLowerCase()}"\n`, code: 1 };
    const { server: usual, search } = conf(ctx);
    const server = !given ? usual : isIp(given) ? given : ctx.world.resolveName(given, ctx.from);
    if (!server) return { stdout: "", stderr: `nslookup: bad address '${given}'\n`, code: 1 };
    const back = isIp(name) && !type;
    const names = back
      ? [backwards(name)]
      : given || name.includes(".") || !search.length
        ? [bare(name)]
        : search.map((d) => `${name}.${bare(d)}`);
    let out = `Server:\t\t${given || server}\nAddress:\t${server}:53\n\n`;
    let code = 0;
    for (const n of names)
      for (const t of back ? ["PTR"] : type ? [type] : ["A", "AAAA"]) {
        const a = ask(ctx, n, t, server);
        if (!a) {
          ctx.shell.pass(5000);
          return { stdout: NO_ANSWER + "\n", stderr: "", code: 1 };
        }
        if (a.status !== "NOERROR") {
          out += `** server can't find ${n}: ${a.status}\n\n`;
          code = 1;
        } else out += (a.own ? "" : "Non-authoritative answer:\n") + told(a.rr, "") + "\n";
      }
    return { stdout: out, stderr: "", code };
  }

  /* ================================================================ host */
  const HOST_USAGE = `Usage: host [-aCdilrTvVw] [-c class] [-N ndots] [-t type] [-W time]
            [-R number] [-m flag] [-p port] hostname [server]
       -a is equivalent to -v -t ANY
       -A is like -a but omits RRSIG, NSEC, NSEC3
       -c specifies query class for non-IN data
       -C compares SOA records on authoritative nameservers
       -d is equivalent to -v
       -l lists all hosts in a domain, using AXFR
       -m set memory debugging flag (trace|record|usage)
       -N changes the number of dots allowed before root lookup is done
       -p specifies the port on the server to query
       -r disables recursive processing
       -R specifies number of retries for UDP packets
       -s a SERVFAIL response should stop query
       -t specifies the query type
       -T enables TCP/IP mode
       -U enables UDP mode
       -v enables verbose output
       -V print version number and exit
       -w specifies to wait forever for a reply
       -W specifies how long to wait for a reply
       -4 use IPv4 query transport only
       -6 use IPv6 query transport only
`;
  C.host = (argv, ctx) => {
    let type = "";
    const pos = [];
    for (let i = 0; i < argv.length; i++)
      if (argv[i] === "-t") type = (argv[++i] || "").toUpperCase();
      else if (/^-[cNRmpW]$/.test(argv[i])) i++;
      else if (argv[i][0] !== "-") pos.push(argv[i]);
    const [name, given] = pos;
    if (!name)
      return {
        stdout: "",
        stderr: HOST_USAGE,
        code: 1,
      };
    const how = conf(ctx);
    if (given) how.server = given;
    const back = isIp(name);
    const { q, a } = back
      ? { q: backwards(name) + ".", a: ask(ctx, backwards(name), "PTR", how.server) }
      : find(ctx, name, type || "A", how);
    if (!a) {
      ctx.shell.pass(10000);
      return { stdout: NO_ANSWER, stderr: "", code: 1 };
    }
    const head = given ? `Using domain server:\nName: ${given}\nAddress: ${given}#53\nAliases: \n\n` : "";
    if (a.status !== "NOERROR") return { stdout: `${head}Host ${q} not found: 3(${a.status})\n`, stderr: "", code: 1 };
    const words = {
      A: "has address",
      CNAME: "is an alias for",
      PTR: "domain name pointer",
      NS: "name server",
      SRV: "has SRV record",
      SOA: "has SOA record",
    };
    if (!answers(a, q)) return type ? `${head}${q} has no ${type} record\n` : head;
    return head + a.rr.map(([n, t, data]) => `${n} ${words[t] || t} ${data}\n`).join("");
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
