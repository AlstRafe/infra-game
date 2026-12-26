/* Redis: the data of a server and the commands that people use first. IG.redis.call(h, ["SET", "a", "1"], me) answers as
 * the protocol does: {ok: "OK"} (a status), {error: "ERR …"}, a number, a string, null (nil) or a list. `me` is the
 * connection: {db, password, multi}. The data is h.redis: {number of the database: {key: {t: type, v: value, until}}}. */
(function (IG) {
  "use strict";
  class Refused extends Error {}
  const no = (text) => {
    throw new Refused(text);
  };
  const OK = { ok: "OK" };
  const SYNTAX = "ERR syntax error";
  const whole = (s) => {
    if (!/^-?\d+$/.test(s) || !Number.isSafeInteger(Number(s))) no("ERR value is not an integer or out of range");
    return Number(s);
  };
  const real = (s) => {
    const n = /^[+-]?inf(inity)?$/i.test(s) ? (s[0] === "-" ? -Infinity : Infinity) : s.trim() ? Number(s) : NaN;
    if (Number.isNaN(n)) no("ERR value is not a valid float");
    return n;
  };
  const shown = (n) => (n === Infinity ? "inf" : n === -Infinity ? "-inf" : String(Number(n.toPrecision(17))));

  /* ---------------------------------------------------------------- the keys of one database */
  const keysOf = (x) => (x.h.redis[x.me.db] = x.h.redis[x.me.db] || {});
  function peek(x, k) {
    const all = keysOf(x);
    const e = Object.prototype.hasOwnProperty.call(all, k) ? all[k] : null;
    if (e && e.until <= x.now) {
      delete all[k];
      return null;
    }
    return e;
  }
  function names(x) {
    return Object.keys(keysOf(x)).filter((k) => peek(x, k));
  }
  /** The value of a key when it has this type, or null. */
  function has(x, k, t) {
    const e = peek(x, k);
    if (e && e.t !== t) no("WRONGTYPE Operation against a key holding the wrong kind of value");
    return e;
  }
  /** The same, made when there is none. */
  function make(x, k, t) {
    return (
      has(x, k, t) ||
      (keysOf(x)[k] = { t, v: t === "string" ? "" : t === "list" || t === "set" ? [] : Object.create(null) })
    );
  }
  const put = (x, k, v, until) => (keysOf(x)[k] = Object.assign({ t: "string", v }, until ? { until } : {}));
  // a list, set or hash without members is no key any more
  function swept(x, k, answer) {
    const e = peek(x, k);
    if (e && e.t !== "string" && !(Array.isArray(e.v) ? e.v : Object.keys(e.v)).length) delete keysOf(x)[k];
    return answer;
  }
  const drop = (x, k) => (peek(x, k) ? (delete keysOf(x)[k], 1) : 0);
  const glob = (p) => IG.bash.globRe(p);
  // start and stop as Redis counts them: from the end when negative, the last one included
  const cut = (list, a, b) => {
    const at = (n) => (n < 0 ? Math.max(0, list.length + n) : n);
    const [from, to] = [at(whole(a)), whole(b) < 0 ? list.length + whole(b) : whole(b)];
    return list.slice(from, to + 1);
  };
  function add(x, k, n) {
    const e = has(x, k, "string");
    const sum = (e ? whole(e.v) : 0) + n;
    if (!Number.isSafeInteger(sum)) no("ERR increment or decrement would overflow");
    if (e) e.v = String(sum);
    else put(x, k, String(sum));
    return sum;
  }
  // the members of a sorted set in the order of their score
  const ranked = (e) =>
    Object.entries(e ? e.v : {}).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const scored = (list, withScores) => list.flatMap(([m, s]) => (withScores ? [m, shown(s)] : [m]));
  const bound = (s) => (s[0] === "(" ? [real(s.slice(1)), true] : [real(s), false]);
  function between(list, min, max) {
    const [lo, loOut] = bound(min);
    const [hi, hiOut] = bound(max);
    return list.filter(([, s]) => (loOut ? s > lo : s >= lo) && (hiOut ? s < hi : s <= hi));
  }

  /* ---------------------------------------------------------------- what INFO and CONFIG say */
  const versionOf = (h) => (h.inside ? h.inside.image.meta.version || "7.4.1" : "7.0.15");
  function info(x, which = "") {
    const { h } = x;
    const total = Object.keys(h.redis).reduce((n, d) => n + names(Object.assign({}, x, { me: { db: d } })).length, 0);
    const bytes = 1048576 + JSON.stringify(h.redis).length * 2;
    const at = h.inside ? h.inside.created : h.bootAt;
    const up = Math.max(0, Math.floor((x.now - (at || x.now)) / 1000));
    const parts = {
      Server: `redis_version:${versionOf(h)}\nredis_git_sha1:00000000\nredis_git_dirty:0\nredis_mode:standalone\nos:Linux ${h.kernel} x86_64\narch_bits:64\nprocess_id:1\ntcp_port:6379\nuptime_in_seconds:${up}\nuptime_in_days:${Math.floor(up / 86400)}\nconfig_file:`,
      Clients: "connected_clients:1\nblocked_clients:0\nmaxclients:10000",
      Memory: `used_memory:${bytes}\nused_memory_human:${(bytes / 1048576).toFixed(2)}M\nmaxmemory:${Number(x.h.redisConf.maxmemory) || 0}\nmaxmemory_human:0B\nmaxmemory_policy:${x.h.redisConf["maxmemory-policy"]}\nmem_fragmentation_ratio:4.21`,
      Persistence: `loading:0\nrdb_changes_since_last_save:${total}\nrdb_bgsave_in_progress:0\nrdb_last_save_time:${Math.floor(x.now / 1000) - up}\nrdb_last_bgsave_status:ok\naof_enabled:${x.h.redisConf.appendonly === "yes" ? 1 : 0}`,
      Stats:
        "total_connections_received:4\ntotal_commands_processed:27\ninstantaneous_ops_per_sec:0\nexpired_keys:0\nevicted_keys:0\nkeyspace_hits:11\nkeyspace_misses:2",
      Replication: "role:master\nconnected_slaves:0",
      CPU: "used_cpu_sys:0.412213\nused_cpu_user:0.385102",
      Cluster: "cluster_enabled:0",
      Keyspace: Object.keys(h.redis)
        .map((d) => [d, names(Object.assign({}, x, { me: { db: d } })), h.redis[d]])
        .filter(([, list]) => list.length)
        .map(
          ([d, list, all]) => `db${d}:keys=${list.length},expires=${list.filter((k) => all[k].until).length},avg_ttl=0`,
        )
        .join("\n"),
    };
    const wanted = Object.keys(parts).filter(
      (p) => !which || /^(all|default|everything)$/i.test(which) || p.toLowerCase() === which.toLowerCase(),
    );
    return wanted
      .map((p) => `# ${p}\n${parts[p]}\n`)
      .join("\n")
      .replace(/\n/g, "\r\n");
  }
  const CONF = {
    "maxmemory": "0",
    "maxmemory-policy": "noeviction",
    "save": "3600 1 300 100 60 10000",
    "appendonly": "no",
    "dir": "/data",
    "dbfilename": "dump.rdb",
    "port": "6379",
    "bind": "* -::*",
    "databases": "16",
    "timeout": "0",
    "maxclients": "10000",
    "loglevel": "notice",
    "requirepass": "",
  };

  /* ---------------------------------------------------------------- commands: [fewest, most arguments, what it does] */
  const many = Infinity;
  /** @type {Record<string, [number, number, (x: any, a: string[]) => any]>} */
  const COMMANDS = {
    ping: [0, 1, (x, [m]) => (m === undefined ? { ok: "PONG" } : m)],
    echo: [1, 1, (x, [m]) => m],
    set: [
      2,
      many,
      (x, [k, v, ...rest]) => {
        const old = peek(x, k);
        let until;
        let get = false;
        for (let i = 0; i < rest.length; i++) {
          const o = rest[i].toUpperCase();
          if (o === "NX" ? old : o === "XX" && !old) return null;
          if (o === "GET") get = true;
          else if (o === "KEEPTTL") until = old && old.until;
          else if (/^(EX|PX|EXAT|PXAT)$/.test(o)) {
            if (rest[i + 1] === undefined) no(SYNTAX);
            const n = whole(rest[++i]);
            if (n <= 0) no("ERR invalid expire time in 'set' command");
            until = (o.endsWith("AT") ? 0 : x.now) + n * (o[0] === "E" ? 1000 : 1);
          } else if (o !== "NX" && o !== "XX") no(SYNTAX);
        }
        const before = get ? has(x, k, "string") : null;
        put(x, k, v, until);
        return get ? before && before.v : OK;
      },
    ],
    setex: [
      3,
      3,
      (x, [k, s, v]) =>
        whole(s) <= 0 ? no("ERR invalid expire time in 'setex' command") : (put(x, k, v, x.now + whole(s) * 1000), OK),
    ],
    psetex: [3, 3, (x, [k, ms, v]) => (put(x, k, v, x.now + whole(ms)), OK)],
    setnx: [2, 2, (x, [k, v]) => (peek(x, k) ? 0 : (put(x, k, v), 1))],
    get: [1, 1, (x, [k]) => (has(x, k, "string") || { v: null }).v],
    getdel: [
      1,
      1,
      (x, [k]) => {
        const e = has(x, k, "string");
        drop(x, k);
        return e && e.v;
      },
    ],
    getset: [
      2,
      2,
      (x, [k, v]) => {
        const e = has(x, k, "string");
        put(x, k, v);
        return e && e.v;
      },
    ],
    mset: [
      2,
      many,
      (x, a) => {
        if (a.length % 2) no("ERR wrong number of arguments for 'mset' command");
        for (let i = 0; i < a.length; i += 2) put(x, a[i], a[i + 1]);
        return OK;
      },
    ],
    mget: [
      1,
      many,
      (x, a) =>
        a.map((k) => {
          const e = peek(x, k);
          return e && e.t === "string" ? e.v : null;
        }),
    ],
    append: [2, 2, (x, [k, v]) => (make(x, k, "string").v += v).length],
    strlen: [1, 1, (x, [k]) => (has(x, k, "string") || { v: "" }).v.length],
    incr: [1, 1, (x, [k]) => add(x, k, 1)],
    decr: [1, 1, (x, [k]) => add(x, k, -1)],
    incrby: [2, 2, (x, [k, n]) => add(x, k, whole(n))],
    decrby: [2, 2, (x, [k, n]) => add(x, k, -whole(n))],
    incrbyfloat: [
      2,
      2,
      (x, [k, n]) => {
        const e = make(x, k, "string");
        return (e.v = shown(real(e.v || "0") + real(n)));
      },
    ],
    del: [1, many, (x, a) => a.reduce((n, k) => n + drop(x, k), 0)],
    unlink: [1, many, (x, a) => a.reduce((n, k) => n + drop(x, k), 0)],
    exists: [1, many, (x, a) => a.filter((k) => peek(x, k)).length],
    type: [1, 1, (x, [k]) => ({ ok: (peek(x, k) || { t: "none" }).t })],
    keys: [1, 1, (x, [p]) => names(x).filter((k) => glob(p).test(k))],
    scan: [
      1,
      many,
      (x, [cursor, ...rest]) => {
        whole(cursor);
        const at = rest.findIndex((r) => /^match$/i.test(r));
        return ["0", names(x).filter((k) => at < 0 || glob(rest[at + 1] || "*").test(k))];
      },
    ],
    randomkey: [0, 0, (x) => names(x)[x.now % Math.max(1, names(x).length)] || null],
    rename: [
      2,
      2,
      (x, [k, to]) => {
        const e = peek(x, k) || no("ERR no such key");
        delete keysOf(x)[k];
        keysOf(x)[to] = e;
        return OK;
      },
    ],
    expire: [2, 3, (x, [k, s]) => until(x, k, x.now + whole(s) * 1000)],
    pexpire: [2, 3, (x, [k, ms]) => until(x, k, x.now + whole(ms))],
    expireat: [2, 3, (x, [k, s]) => until(x, k, whole(s) * 1000)],
    ttl: [1, 1, (x, [k]) => left(x, k, 1000)],
    pttl: [1, 1, (x, [k]) => left(x, k, 1)],
    persist: [1, 1, (x, [k]) => (peek(x, k) && peek(x, k).until ? (delete peek(x, k).until, 1) : 0)],
    /* lists */
    lpush: [2, many, (x, [k, ...v]) => make(x, k, "list").v.unshift(...v.reverse())],
    rpush: [2, many, (x, [k, ...v]) => make(x, k, "list").v.push(...v)],
    lpop: [1, 2, (x, [k, n]) => pop(x, k, n, (l) => l.shift())],
    rpop: [1, 2, (x, [k, n]) => pop(x, k, n, (l) => l.pop())],
    llen: [1, 1, (x, [k]) => listOf(x, k).length],
    lrange: [3, 3, (x, [k, a, b]) => cut(listOf(x, k), a, b)],
    lindex: [
      2,
      2,
      (x, [k, n]) => {
        const v = listOf(x, k).at(whole(n));
        return v === undefined ? null : v;
      },
    ],
    lset: [
      3,
      3,
      (x, [k, n, v]) => {
        const l = (has(x, k, "list") || no("ERR no such key")).v;
        const i = whole(n) < 0 ? l.length + whole(n) : whole(n);
        if (!(i in l)) no("ERR index out of range");
        l[i] = v;
        return OK;
      },
    ],
    lrem: [
      3,
      3,
      (x, [k, n, v]) => {
        const l = listOf(x, k);
        const most = Math.abs(whole(n)) || Infinity;
        let gone = 0;
        for (let i = whole(n) < 0 ? l.length - 1 : 0; i >= 0 && i < l.length && gone < most; i += whole(n) < 0 ? -1 : 1)
          if (l[i] === v) {
            l.splice(i, 1);
            gone++;
            if (whole(n) >= 0) i--;
          }
        return swept(x, k, gone);
      },
    ],
    ltrim: [
      3,
      3,
      (x, [k, a, b]) => {
        const e = has(x, k, "list");
        if (e) e.v = cut(e.v, a, b);
        return swept(x, k, OK);
      },
    ],
    /* sets */
    sadd: [
      2,
      many,
      (x, [k, ...v]) => {
        const s = make(x, k, "set").v;
        const before = s.length;
        for (const m of v) if (!s.includes(m)) s.push(m);
        return s.length - before;
      },
    ],
    srem: [
      2,
      many,
      (x, [k, ...v]) => {
        const e = has(x, k, "set");
        const before = e ? e.v.length : 0;
        if (e) e.v = e.v.filter((m) => !v.includes(m));
        return swept(x, k, before - (e ? e.v.length : 0));
      },
    ],
    smembers: [1, 1, (x, [k]) => setOf(x, k).slice()],
    sismember: [2, 2, (x, [k, m]) => (setOf(x, k).includes(m) ? 1 : 0)],
    scard: [1, 1, (x, [k]) => setOf(x, k).length],
    sinter: [1, many, (x, [k, ...o]) => setOf(x, k).filter((m) => o.every((k2) => setOf(x, k2).includes(m)))],
    sunion: [1, many, (x, a) => [...new Set(a.flatMap((k) => setOf(x, k)))]],
    sdiff: [1, many, (x, [k, ...o]) => setOf(x, k).filter((m) => !o.some((k2) => setOf(x, k2).includes(m)))],
    /* hashes */
    hset: [
      3,
      many,
      (x, [k, ...a]) => {
        if (a.length % 2) no("ERR wrong number of arguments for 'hset' command");
        const m = make(x, k, "hash").v;
        let fresh = 0;
        for (let i = 0; i < a.length; i += 2) {
          if (!(a[i] in m)) fresh++;
          m[a[i]] = a[i + 1];
        }
        return fresh;
      },
    ],
    hmset: [3, many, (x, a) => (COMMANDS.hset[2](x, a), OK)],
    hsetnx: [3, 3, (x, [k, f, v]) => (f in hashOf(x, k) ? 0 : ((make(x, k, "hash").v[f] = v), 1))],
    hget: [2, 2, (x, [k, f]) => (f in hashOf(x, k) ? hashOf(x, k)[f] : null)],
    hmget: [2, many, (x, [k, ...f]) => f.map((n) => (n in hashOf(x, k) ? hashOf(x, k)[n] : null))],
    hgetall: [1, 1, (x, [k]) => Object.entries(hashOf(x, k)).flat()],
    hdel: [
      2,
      many,
      (x, [k, ...f]) => {
        const m = hashOf(x, k);
        return swept(x, k, f.filter((n) => n in m && delete m[n]).length);
      },
    ],
    hexists: [2, 2, (x, [k, f]) => (f in hashOf(x, k) ? 1 : 0)],
    hkeys: [1, 1, (x, [k]) => Object.keys(hashOf(x, k))],
    hvals: [1, 1, (x, [k]) => Object.values(hashOf(x, k))],
    hlen: [1, 1, (x, [k]) => Object.keys(hashOf(x, k)).length],
    hincrby: [
      3,
      3,
      (x, [k, f, n]) => {
        const m = make(x, k, "hash").v;
        if (f in m && !/^-?\d+$/.test(m[f])) no("ERR hash value is not an integer");
        m[f] = String(Number(m[f] || 0) + whole(n));
        return Number(m[f]);
      },
    ],
    /* sorted sets */
    zadd: [
      3,
      many,
      (x, [k, ...a]) => {
        const flags = [];
        while (/^(nx|xx|gt|lt|ch|incr)$/i.test(a[0] || "")) flags.push(a.shift().toUpperCase());
        if (!a.length || a.length % 2) no(SYNTAX);
        const pairs = a.flatMap((s, i) => (i % 2 ? [] : [[real(s), a[i + 1]]]));
        const m = make(x, k, "zset").v;
        let fresh = 0;
        for (const [s, name] of pairs) {
          if (flags.includes("NX") ? name in m : flags.includes("XX") && !(name in m)) continue;
          if (!(name in m)) fresh++;
          m[name] = s;
        }
        return swept(x, k, fresh);
      },
    ],
    zrem: [
      2,
      many,
      (x, [k, ...n]) => {
        const m = (has(x, k, "zset") || { v: {} }).v;
        return swept(x, k, n.filter((name) => name in m && delete m[name]).length);
      },
    ],
    zscore: [
      2,
      2,
      (x, [k, n]) => {
        const e = has(x, k, "zset");
        return e && n in e.v ? shown(e.v[n]) : null;
      },
    ],
    zincrby: [
      3,
      3,
      (x, [k, by, n]) => {
        const m = make(x, k, "zset").v;
        return shown((m[n] = (m[n] || 0) + real(by)));
      },
    ],
    zcard: [1, 1, (x, [k]) => ranked(has(x, k, "zset")).length],
    zrank: [2, 2, (x, [k, n]) => rank(ranked(has(x, k, "zset")), n)],
    zrevrank: [2, 2, (x, [k, n]) => rank(ranked(has(x, k, "zset")).reverse(), n)],
    zrange: [
      3,
      many,
      (x, [k, a, b, ...o]) => {
        const f = o.map((v) => v.toUpperCase());
        const rev = f.includes("REV");
        const all = ranked(has(x, k, "zset"));
        const list = f.includes("BYSCORE")
          ? rev
            ? between(all, b, a).reverse()
            : between(all, a, b)
          : cut(rev ? all.reverse() : all, a, b);
        return scored(list, f.includes("WITHSCORES"));
      },
    ],
    zrevrange: [
      3,
      4,
      (x, [k, a, b, o]) => scored(cut(ranked(has(x, k, "zset")).reverse(), a, b), /^withscores$/i.test(o || "")),
    ],
    zrangebyscore: [
      3,
      many,
      (x, [k, a, b, ...o]) =>
        scored(
          between(ranked(has(x, k, "zset")), a, b),
          o.some((v) => /^withscores$/i.test(v)),
        ),
    ],
    zcount: [3, 3, (x, [k, a, b]) => between(ranked(has(x, k, "zset")), a, b).length],
    /* the server */
    dbsize: [0, 0, (x) => names(x).length],
    flushdb: [0, 1, (x) => ((x.h.redis[x.me.db] = {}), OK)],
    flushall: [0, 1, (x) => ((x.h.redis = {}), OK)],
    select: [
      1,
      1,
      (x, [n]) => {
        if (!/^\d+$/.test(n)) no("ERR invalid DB index");
        if (Number(n) > 15) no("ERR DB index is out of range");
        x.me.db = Number(n);
        return OK;
      },
    ],
    auth: [
      1,
      2,
      (x, a) => {
        const { requirepass } = x.h.redisConf;
        if (!requirepass)
          no(
            "ERR AUTH <password> called without any password configured for the default user. Are you sure your configuration is correct?",
          );
        if (a[a.length - 1] !== requirepass) no("WRONGPASS invalid username-password pair or user is disabled.");
        x.me.password = requirepass;
        return OK;
      },
    ],
    info: [0, 1, (x, [s]) => info(x, s)],
    config: [
      1,
      many,
      (x, [verb, name = "", value]) => {
        const conf = x.h.redisConf;
        if (/^get$/i.test(verb))
          return Object.entries(conf)
            .filter(([k]) => glob(name.toLowerCase()).test(k))
            .flat();
        if (/^set$/i.test(verb)) {
          if (!(name.toLowerCase() in conf)) no(`ERR Unknown option or number of arguments for CONFIG SET - '${name}'`);
          conf[name.toLowerCase()] = value;
          return OK;
        }
        if (/^rewrite$/i.test(verb)) no("ERR The server is running without a config file");
        if (/^resetstat$/i.test(verb)) return OK;
        return no(`ERR unknown subcommand '${verb}'. Try CONFIG HELP.`);
      },
    ],
    time: [0, 0, (x) => [String(Math.floor(x.now / 1000)), String((x.now % 1000) * 1000)]],
    save: [0, 0, (x) => (keep(x.h), OK)],
    bgsave: [0, 1, (x) => (keep(x.h), { ok: "Background saving started" })],
    lastsave: [0, 0, (x) => Math.floor(x.now / 1000)],
    client: [
      1,
      many,
      (x, [verb, name]) => {
        if (/^list$/i.test(verb))
          return `id=7 addr=127.0.0.1:48210 laddr=127.0.0.1:6379 fd=8 name=${x.me.name || ""} age=0 idle=0 flags=N db=${x.me.db} sub=0 psub=0 ssub=0 multi=-1 watch=0 qbuf=26 qbuf-free=20448 cmd=client|list user=default redir=-1 resp=2 lib-name= lib-ver=\n`;
        if (/^setname$/i.test(verb)) return ((x.me.name = name), OK);
        if (/^getname$/i.test(verb)) return x.me.name || null;
        if (/^id$/i.test(verb)) return 7;
        return no(`ERR unknown subcommand '${verb}'. Try CLIENT HELP.`);
      },
    ],
    command: [0, many, (x, [verb]) => (/^count$/i.test(verb || "") ? 241 : Object.keys(COMMANDS))],
    publish: [2, 2, () => 0],
    object: [
      2,
      2,
      (x, [verb, k]) => {
        const e = peek(x, k) || no("ERR no such key");
        if (!/^encoding$/i.test(verb)) return 1;
        const kinds = { list: "listpack", set: "listpack", hash: "listpack", zset: "listpack" };
        return kinds[e.t] || (/^-?\d+$/.test(e.v) ? "int" : e.v.length > 44 ? "raw" : "embstr");
      },
    ],
    memory: [2, 2, (x, [, k]) => (peek(x, k) ? 56 + JSON.stringify(peek(x, k).v).length : null)],
    slowlog: [1, 2, (x, [verb]) => (/^len$/i.test(verb) ? 0 : /^reset$/i.test(verb) ? OK : [])],
    role: [0, 0, () => ["master", 0, []]],
    multi: [0, 0, (x) => (x.me.multi ? no("ERR MULTI calls can not be nested") : ((x.me.multi = []), OK))],
    discard: [0, 0, (x) => (x.me.multi ? ((x.me.multi = null), OK) : no("ERR DISCARD without MULTI"))],
    exec: [
      0,
      0,
      (x) => {
        const list = x.me.multi || no("ERR EXEC without MULTI");
        x.me.multi = null;
        return list.map((a) => call(x.h, a, x.me));
      },
    ],
  };
  const listOf = (x, k) => (has(x, k, "list") || { v: [] }).v;
  const setOf = (x, k) => (has(x, k, "set") || { v: [] }).v;
  const hashOf = (x, k) => (has(x, k, "hash") || { v: Object.create(null) }).v;
  const rank = (list, name) => {
    const i = list.findIndex(([m]) => m === name);
    return i < 0 ? null : i;
  };
  function pop(x, k, n, take) {
    const e = has(x, k, "list");
    if (!e) return null;
    const got = Array.from({ length: Math.min(e.v.length, n === undefined ? 1 : whole(n)) }, () => take(e.v));
    return swept(x, k, n === undefined ? got[0] : got);
  }
  function until(x, k, at) {
    const e = peek(x, k);
    if (!e) return 0;
    if (at <= x.now) drop(x, k);
    else e.until = at;
    return 1;
  }
  function left(x, k, unit) {
    const e = peek(x, k);
    return !e ? -2 : e.until ? Math.round((e.until - x.now) / unit) : -1;
  }

  /* ---------------------------------------------------------------- the server */
  const DUMP = "/data/dump.rdb";
  const MAGIC = "REDIS0011";
  /** The data goes to dump.rdb (SAVE, and when the server is stopped). */
  function keep(h) {
    const file = h.inside ? DUMP : "/var/lib/redis/dump.rdb";
    if (Object.values(h.redis || {}).some((d) => Object.keys(d).length) || h.vfs.isFile(file))
      h.vfs.write(file, MAGIC + JSON.stringify(h.redis), { owner: "redis", group: "redis", mkdirs: true });
  }
  /** A server that starts: with what the last one has saved. conf: the options of its command line */
  function open(h, conf = {}) {
    const kept = h.vfs.read(h.inside ? DUMP : "/var/lib/redis/dump.rdb") || "";
    h.redis = kept.startsWith(MAGIC) ? JSON.parse(kept.slice(MAGIC.length)) : {};
    for (const d of Object.values(h.redis))
      for (const e of Object.values(d)) if (/^(hash|zset)$/.test(e.t)) e.v = Object.assign(Object.create(null), e.v);
    h.redisConf = Object.assign({}, CONF, conf);
  }
  function call(h, args, me = {}) {
    if (!h.redis) open(h);
    me.db = me.db || 0;
    const [name, ...a] = args;
    const c = Object.prototype.hasOwnProperty.call(COMMANDS, name.toLowerCase()) && COMMANDS[name.toLowerCase()];
    if (h.redisConf.requirepass && me.password !== h.redisConf.requirepass && !/^auth$/i.test(name))
      return { error: "NOAUTH Authentication required." };
    if (!c)
      return {
        error: `ERR unknown command '${name}', with args beginning with: ${a.map((v) => `'${v}' `).join("")}`,
      };
    if (a.length < c[0] || a.length > c[1])
      return { error: `ERR wrong number of arguments for '${name.toLowerCase()}' command` };
    if (me.multi && !/^(exec|discard|multi)$/i.test(name)) {
      me.multi.push(args);
      return { ok: "QUEUED" };
    }
    try {
      return c[2]({ h, me, now: h.world.now() }, a);
    } catch (e) {
      if (e instanceof Refused) return { error: e.message };
      throw e;
    }
  }
  IG.redis = { call, open, keep, versionOf, commands: () => Object.keys(COMMANDS) };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
