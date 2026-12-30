/* What a Python program (sim/python.js) sees of the lab: files, time, processes, the network, and the libraries that
 * people use on their first servers (flask, fastapi, redis, requests, psycopg2). A third-party module is there only
 * after pip has installed it. IG.pylib(sh) gives the library of a program that runs in a shell. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { VFS } = IG;
  const P = IG.python;
  const {
    F,
    T,
    D,
    S,
    Bytes,
    Class,
    Obj,
    Module,
    Fn,
    Gen,
    PyErr,
    Endless,
    ERRORS,
    tuple,
    named,
    small,
    typeName,
    isNum,
    nv,
  } = P;
  const bytesOf = (s) => new Bytes(unescape_(encodeURIComponent(s)));
  const unescape_ = (s) => s.replace(/%([0-9A-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  const textOf = (v) => {
    if (!(v instanceof Bytes)) return v;
    try {
      return decodeURIComponent([...v.v].map((c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0")).join(""));
    } catch (e) {
      return v.v;
    }
  };
  /** A value with attributes that JavaScript works out: {name: value or (args, kw) => …}. */
  /** @returns {any} */
  const thing = (name, attrs, more = {}) =>
    Object.assign({ typeName: name, attrs, getAttr: (n) => attrs[n], setAttr: (n, v) => void (attrs[n] = v) }, more);
  const errorClass = (name, base, module) => Object.assign(new Class(name, [base]), { module });
  /** A JavaScript function that works as a method of a Python class. */
  const method = (f) => Object.assign(f, { method: true });
  // a generator of JavaScript as an iterator of Python
  const lazy = (name, f) => new Gen(f(), name);

  const STDLIB =
    "abc argparse array ast asyncio atexit base64 bisect calendar cmath codecs collections concurrent configparser contextlib copy csv ctypes dataclasses datetime decimal difflib dis email enum errno fcntl fileinput fnmatch fractions ftplib functools gc getpass gettext glob grp gzip hashlib heapq hmac html http imaplib importlib inspect io ipaddress itertools json keyword linecache locale logging lzma mailbox math mimetypes mmap multiprocessing netrc numbers operator optparse os pathlib pdb pickle pkgutil platform plistlib poplib pprint profile pwd queue random re readline resource sched secrets select selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 ssl stat statistics string struct subprocess symtable sys sysconfig syslog tarfile tempfile termios textwrap threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty types typing unicodedata unittest urllib uuid venv warnings wave weakref webbrowser wsgiref xml xmlrpc zipfile zipimport zlib zoneinfo __future__".split(
      " ",
    );
  // name of the module → name of the package
  const PACKAGES = {
    yaml: "pyyaml",
    flask_cors: "flask-cors",
    dotenv: "python-dotenv",
    psycopg2: "psycopg2-binary",
    PIL: "pillow",
    cv2: "opencv-python",
    bs4: "beautifulsoup4",
    sklearn: "scikit-learn",
    MySQLdb: "mysqlclient",
    jwt: "pyjwt",
    dateutil: "python-dateutil",
  };

  /* ---------------------------------------------------------------- dates */
  const DAY = 86400e3;
  function dates(py, sh) {
    const zone = () => (IG.zone ? IG.zone(sh.host.tz || "UTC", py.now()).off || 0 : 0) * 60e3;
    // ms: the clock on the wall as if it were UTC; off: minutes east of UTC, or null
    const Dt = /** @type {any} */ (
      class Dt {
        constructor(ms, off = null, kind = "datetime.datetime", micro = 0) {
          this.ms = ms;
          this.off = off;
          this.typeName = kind;
          this.micro = micro;
          this.z = null; // the time zone object
        }
        get d() {
          return new Date(this.ms);
        }
        get day() {
          return this.typeName === "datetime.date";
        }
        get utc() {
          return this.off === null ? this.ms - zone() : this.ms - this.off * 60e3;
        }
        order(o) {
          return this.off === null ? this.ms - o.ms : this.utc - o.utc;
        }
        equals(o) {
          return o instanceof Dt && this.order(o) === 0;
        }
        key() {
          return `dt${this.typeName}${this.utc}`;
        }
        offset() {
          if (this.off === null) return "";
          const a = Math.abs(this.off);
          return `${this.off < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
        }
        iso(sep = "T", spec = "auto") {
          const t = this.d.toISOString();
          if (this.day) return t.slice(0, 10);
          const us = String((((this.ms % 1000) + 1000) % 1000) * 1000 + this.micro).padStart(6, "0");
          const frac =
            spec === "seconds" ? "" : spec === "milliseconds" ? "." + us.slice(0, 3) : us === "000000" ? "" : "." + us;
          return `${t.slice(0, 10)}${sep}${t.slice(11, 19)}${frac}${this.offset()}`;
        }
        text() {
          return this.iso(" ");
        }
        repr() {
          const { d } = this;
          const list = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
          if (!this.day) list.push(d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
          const us = (((this.ms % 1000) + 1000) % 1000) * 1000 + this.micro;
          if (us) list.push(us);
          else if (list.length === 6 && !list[5]) list.pop();
          return `${this.typeName}(${list.join(", ")}${this.off === null ? "" : `, tzinfo=${this.z ? py.repr(this.z) : this.off ? `datetime.timezone(${delta(this.off * 60e3).repr()})` : "datetime.timezone.utc"}`})`;
        }
        format(spec) {
          return IG.strftime(
            spec
              .replace(/%f/g, String((this.ms % 1000) * 1000 + this.micro).padStart(6, "0"))
              .replace(/%z/g, this.offset().replace(":", ""))
              .replace(
                /%Z/g,
                this.off === null
                  ? ""
                  : this.z && this.z.zoneAt
                    ? this.z.zoneAt(this.utc).abbr
                    : this.off
                      ? `UTC${this.offset()}`
                      : "UTC",
              ),
            this.ms,
          );
        }
        operate(op, o) {
          if (o && o.span !== undefined && (op === "+" || op === "-"))
            return new Dt(this.ms + (op === "+" ? o.span : -o.span), this.off, this.typeName, this.micro);
          if (op === "-" && o instanceof Dt) return delta(this.off === null ? this.ms - o.ms : this.utc - o.utc);
          return undefined;
        }
        getAttr(n) {
          const { d } = this;
          const v = {
            year: d.getUTCFullYear(),
            month: d.getUTCMonth() + 1,
            day: d.getUTCDate(),
            hour: d.getUTCHours(),
            minute: d.getUTCMinutes(),
            second: d.getUTCSeconds(),
            microsecond: (this.ms % 1000) * 1000 + this.micro,
            tzinfo: this.off === null ? null : this.z || tz(this.off),
          };
          if (n in v) return v[n];
          const f = {
            isoformat: ([sep], kw) => this.iso(sep || kw.sep || "T", kw.timespec),
            strftime: ([f0]) => this.format(f0),
            timestamp: () => new F(this.utc / 1000),
            isocalendar: () => {
              const day = Date.UTC(
                new Date(this.ms).getUTCFullYear(),
                new Date(this.ms).getUTCMonth(),
                new Date(this.ms).getUTCDate(),
              );
              const wd = new Date(day).getUTCDay() || 7;
              const thursday = day + (4 - wd) * DAY;
              const y = new Date(thursday).getUTCFullYear();
              return named(
                "datetime.IsoCalendarDate",
                ["year", "week", "weekday"],
                [y, Math.floor((thursday - Date.UTC(y, 0, 1)) / DAY / 7) + 1, wd],
              );
            },
            weekday: () => (d.getUTCDay() + 6) % 7,
            isoweekday: () => d.getUTCDay() || 7,
            date: () => new Dt(Math.floor(this.ms / DAY) * DAY, null, "datetime.date"),
            time: () => thing("datetime.time", {}, { text: () => this.iso(" ").slice(11) }),
            ctime: () => IG.strftime("%a %b %e %T %Y", this.ms),
            utcoffset: () => (this.off === null ? null : delta(this.off * 60e3)),
            astimezone: ([z]) => {
              const off = z ? offAt(z, this.utc) : zone() / 60e3;
              return Object.assign(new Dt(this.utc + off * 60e3, off, this.typeName, this.micro), z ? { z } : {});
            },
            replace: (a, kw) => {
              const at = [
                kw.year ?? v.year,
                (kw.month ?? v.month) - 1,
                kw.day ?? v.day,
                kw.hour ?? v.hour,
                kw.minute ?? v.minute,
                kw.second ?? v.second,
              ];
              const us = kw.microsecond ?? v.microsecond;
              return new Dt(
                Date.UTC(at[0], at[1], at[2], at[3], at[4], at[5]) + Math.floor(us / 1000),
                "tzinfo" in kw ? (kw.tzinfo ? kw.tzinfo.off : null) : this.off,
                this.typeName,
                us % 1000,
              );
            },
          }[n];
          return f;
        }
      }
    );
    const tz = (off) =>
      thing(
        "datetime.timezone",
        {},
        {
          off,
          text: () => (off ? `UTC${new Dt(0, off).offset()}` : "UTC"),
          repr: () => (off ? `datetime.timezone(${delta(off * 60e3).repr()})` : "datetime.timezone.utc"),
        },
      );
    const delta = (span) =>
      thing(
        "datetime.timedelta",
        {
          days: Math.floor(span / DAY),
          seconds: Math.floor((((span % DAY) + DAY) % DAY) / 1000),
          microseconds: (((span % 1000) + 1000) % 1000) * 1000,
          total_seconds: () => new F(span / 1000),
        },
        {
          span,
          order: (o) => span - o.span,
          equals: (o) => !!o && o.span === span,
          operate: (op, o) => {
            if (o && o.span !== undefined)
              return op === "+"
                ? delta(span + o.span)
                : op === "-"
                  ? delta(span - o.span)
                  : op === "/"
                    ? new F(span / o.span)
                    : undefined;
            if (o instanceof Dt && op === "+") return o.operate("+", { span });
            if (isNum(o))
              return op === "*" ? delta(span * nv(o)) : op === "/" || op === "//" ? delta(span / nv(o)) : undefined;
            return undefined;
          },
          reverse: (op, o) => (op === "*" && isNum(o) ? delta(span * nv(o)) : undefined),
          truth: () => span !== 0,
          repr: () => {
            const days = Math.floor(span / DAY);
            const s = Math.floor((span - days * DAY) / 1000);
            const us = Math.round((((span % 1000) + 1000) % 1000) * 1000);
            const parts = [
              ["days", days],
              ["seconds", s],
              ["microseconds", us],
            ].filter((x) => x[1]);
            return `datetime.timedelta(${parts.length ? parts.map((x) => x.join("=")).join(", ") : "0"})`;
          },
          key: () => "td" + span,
          text: () => {
            const days = Math.floor(span / DAY);
            const s = Math.floor((span - days * DAY) / 1000);
            const us = Math.round((((span % 1000) + 1000) % 1000) * 1000);
            const t = `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}${us ? "." + String(us).padStart(6, "0") : ""}`;
            return days ? `${days} day${Math.abs(days) === 1 ? "" : "s"}, ${t}` : t;
          },
        },
      );
    const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
    function strptime(text, fmt) {
      const keys = [];
      const re = fmt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%(.)/g, (m, c) => {
        const part = {
          Y: "\\d{4}",
          m: "\\d{1,2}",
          d: "\\d{1,2}",
          H: "\\d{1,2}",
          M: "\\d{1,2}",
          S: "\\d{1,2}",
          f: "\\d{1,6}",
          y: "\\d{2}",
          b: "[A-Za-z]{3}",
          B: "[A-Za-z]+",
          z: "[+-]\\d{2}:?\\d{2}|Z",
          j: "\\d{1,3}",
          p: "[AaPp][Mm]",
          I: "\\d{1,2}",
          a: "[A-Za-z]{3}",
          A: "[A-Za-z]+",
        }[c];
        if (!part) return c === "T" ? "\\d{2}:\\d{2}:\\d{2}" : "%";
        keys.push(c);
        return `(${part})`;
      });
      const m = new RegExp(`^${re}$`).exec(text);
      if (!m) throw py.err("ValueError", `time data ${py.repr(text)} does not match format ${py.repr(fmt)}`);
      const v = { Y: 1900, m: 1, d: 1, H: 0, M: 0, S: 0, f: "0" };
      keys.forEach((k, i) => (v[k] = m[i + 1]));
      if (v.b || v.B)
        v.m =
          MONTHS.indexOf(
            String(v.b || v.B)
              .slice(0, 3)
              .toLowerCase(),
          ) + 1;
      if (v.y) v.Y = Number(v.y) + (Number(v.y) < 69 ? 2000 : 1900);
      if (v.I) v.H = (Number(v.I) % 12) + (/p/i.test(v.p || "") ? 12 : 0);
      const us = Number(String(v.f).padEnd(6, "0"));
      const off = v.z
        ? v.z === "Z"
          ? 0
          : (v.z[0] === "-" ? -1 : 1) * (Number(v.z.slice(1, 3)) * 60 + Number(v.z.slice(-2)))
        : null;
      return new Dt(Date.UTC(v.Y, v.m - 1, v.d, v.H, v.M, v.S) + Math.floor(us / 1000), off, undefined, us % 1000);
    }
    // ZoneInfo("Asia/Tokyo"): how far it is from UTC depends on the day
    const zoneOf = (n) => {
      if (!IG.zone(n, py.now()))
        throw py.err(
          errorClass("ZoneInfoNotFoundError", ERRORS.KeyError, "zoneinfo._common"),
          `No time zone found with key ${n}`,
        );
      return thing(
        "zoneinfo.ZoneInfo",
        { key: n },
        {
          get off() {
            return IG.zone(n, py.now()).off;
          },
          zoneAt: (t) => IG.zone(n, t),
          text: () => n,
          repr: () => `zoneinfo.ZoneInfo(key='${n}')`,
        },
      );
    };
    const offAt = (z, t) => (z.zoneAt ? z.zoneAt(t).off : z.off);
    const now = (z) =>
      z
        ? Object.assign(new Dt(py.now() + offAt(z, py.now()) * 60e3, offAt(z, py.now()), undefined, 417), { z })
        : new Dt(py.now() + zone(), null, undefined, 417);
    const checked = (y, mo, d, h, mi, s, us) => {
      const whole = [y, mo, d, h, mi, s, us].find((x) => typeof x !== "number");
      if (whole !== undefined)
        throw py.err(
          "TypeError",
          whole instanceof F
            ? `'float' object cannot be interpreted as an integer`
            : `'${typeName(whole)}' object cannot be interpreted as an integer`,
        );
      const no = (text) => py.err("ValueError", text);
      if (y < 1 || y > 9999) throw no(`year ${y} is out of range`);
      if (mo < 1 || mo > 12) throw no("month must be in 1..12");
      if (d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) throw no("day is out of range for month");
      if (h < 0 || h > 23) throw no("hour must be in 0..23");
      if (mi < 0 || mi > 59) throw no("minute must be in 0..59");
      if (s < 0 || s > 59) throw no("second must be in 0..59");
      return Date.UTC(y, mo - 1, d, h, mi, s) + Math.floor(us / 1000);
    };
    const make = (kind) =>
      Object.assign(new Class(kind), {
        module: "datetime",
        test: (v) => v instanceof Dt && (kind === "date" || !v.day),
        make: ([y, mo, d, h = 0, mi = 0, s = 0, us = 0, z], kw) => {
          const micro = kw.microsecond ?? us;
          for (const [i, [k, v]] of [
            ["year", kw.year ?? y],
            ["month", kw.month ?? mo],
            ["day", kw.day ?? d],
          ].entries())
            if (v === undefined) throw py.err("TypeError", `function missing required argument '${k}' (pos ${i + 1})`);
          const ms = checked(
            kw.year ?? y,
            kw.month ?? mo,
            kw.day ?? d,
            kw.hour ?? h,
            kw.minute ?? mi,
            kw.second ?? s,
            micro,
          );
          const at = kw.tzinfo ?? z;
          return Object.assign(
            new Dt(ms, at ? offAt(at, ms) : null, `datetime.${kind}`, micro % 1000),
            at ? { z: at } : {},
          );
        },
        attrs: {
          now: ([z], kw) => now(z || (kw && kw.tz)),
          utcnow: () => new Dt(py.now(), null, undefined, 417),
          today: () =>
            kind === "date" ? new Dt(Math.floor((py.now() + zone()) / DAY) * DAY, null, "datetime.date") : now(),
          fromtimestamp: ([t, z], kw) => {
            const at = z || kw.tz;
            const ms = Math.floor(nv(t) * 1000);
            const us = Math.round((nv(t) * 1000 - ms) * 1000);
            return at
              ? Object.assign(new Dt(ms + offAt(at, ms) * 60e3, offAt(at, ms), undefined, us), { z: at })
              : new Dt(ms + zone(), null, `datetime.${kind}`, us);
          },
          strptime: ([t, f]) => strptime(t, f),
          fromisoformat: ([t]) => {
            const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?(Z|[+-]\d\d:?\d\d)?)?$/.exec(
              t,
            );
            if (!m) throw py.err("ValueError", `Invalid isoformat string: ${py.repr(t)}`);
            const us = Number((m[7] || "").padEnd(6, "0"));
            return new Dt(
              Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) + Math.floor(us / 1000),
              m[8]
                ? m[8] === "Z"
                  ? 0
                  : (m[8][0] === "-" ? -1 : 1) * (Number(m[8].slice(1, 3)) * 60 + Number(m[8].slice(-2)))
                : null,
              `datetime.${kind}`,
              us % 1000,
            );
          },
        },
      });
    const utc = tz(0);
    return {
      Dt,
      delta,
      zoneOf,
      module: () =>
        new Module("datetime", {
          datetime: make("datetime"),
          date: make("date"),
          timedelta: Object.assign(new Class("timedelta"), {
            module: "datetime",
            test: (v) => !!v && v.span !== undefined,
            make: ([d = 0, s = 0, us = 0], kw) => {
              const g = (k, or = 0) => nv(kw[k] ?? or);
              return delta(
                g("weeks") * 7 * DAY +
                  g("days", d) * DAY +
                  g("hours") * 3600e3 +
                  g("minutes") * 60e3 +
                  g("seconds", s) * 1000 +
                  g("milliseconds") +
                  g("microseconds", us) / 1000,
              );
            },
          }),
          timezone: Object.assign(new Class("timezone"), { make: ([d]) => tz(d.span / 60e3), attrs: { utc } }),
          UTC: utc,
        }),
    };
  }

  /* ---------------------------------------------------------------- JSON */
  const pyJson = (py, v) => {
    if (Array.isArray(v)) return v.map((x) => pyJson(py, x));
    if (v && typeof v === "object" && !(v instanceof F))
      return new D(
        py,
        Object.entries(v).map(([k, x]) => [k, pyJson(py, x)]),
      );
    return typeof v === "number" && !Number.isInteger(v) ? new F(v) : v === undefined ? null : v;
  };
  // JSON.parse forgets that 1.0 is a float: a reader of its own
  function loads(py, text, bad) {
    let i = 0;
    const s = text;
    const fail = (what, at = i, end = false) => {
      const before = s.slice(0, at).split("\n");
      const [lineno, colno] = [before.length, before[before.length - 1].length + 1];
      const e = py.err(bad, `${what}: line ${lineno} column ${colno} (char ${at})`, {
        msg: what,
        doc: s,
        pos: at,
        lineno,
        colno,
      });
      const [a, b, c] = py.old(13) ? [346, 337, 353] : [352, 345, 361];
      py.lib(e, [
        ["json/__init__.py", a, "loads", "    return _default_decoder.decode(s)", 11],
        end
          ? ["json/decoder.py", b + 3, "decode", '        raise JSONDecodeError("Extra data", s, end)']
          : ["json/decoder.py", b, "decode", "        obj, end = self.raw_decode(s, idx=_w(s, 0).end())", 19],
        ...(end
          ? []
          : what === "Expecting value"
            ? [
                [
                  "json/decoder.py",
                  c + 2,
                  "raw_decode",
                  '            raise JSONDecodeError("Expecting value", s, err.value) from None',
                ],
              ]
            : [["json/decoder.py", c, "raw_decode", "            obj, end = self.scan_once(s, idx)", 23]]),
      ]);
      throw e;
    };
    const space = () => {
      while (/\s/.test(s[i] || "")) i++;
    };
    const value = () => {
      space();
      const c = s[i];
      if (c === "{") {
        const d = new D(py);
        i++;
        space();
        if (s[i] === "}") return (i++, d);
        for (;;) {
          space();
          if (s[i] !== '"') fail("Expecting property name enclosed in double quotes");
          const k = value();
          space();
          if (s[i] !== ":") fail("Expecting ':' delimiter");
          i++;
          d.set(k, value());
          space();
          if (s[i] === "}") return (i++, d);
          if (s[i] !== ",") fail("Expecting ',' delimiter");
          i++;
        }
      }
      if (c === "[") {
        const l = [];
        i++;
        space();
        if (s[i] === "]") return (i++, l);
        for (;;) {
          l.push(value());
          space();
          if (s[i] === "]") return (i++, l);
          if (s[i] !== ",") fail("Expecting ',' delimiter");
          i++;
        }
      }
      if (c === '"') {
        const m = /^"(?:[^"\\\n]|\\.)*"/.exec(s.slice(i));
        if (!m) {
          const [, body] = /^"((?:[^"\\\n]|\\.)*)/.exec(s.slice(i));
          if (s[i + 1 + body.length] === "\n") fail("Invalid control character at", i + 1 + body.length);
          fail("Unterminated string starting at");
        }
        const esc = /\\(?!["\\/bfnrt]|u[\da-fA-F]{4})/.exec(m[0].replace(/\\\\/g, "__"));
        if (esc) fail("Invalid \\escape", i + esc.index);
        i += m[0].length;
        return JSON.parse(m[0]);
      }
      const m = /^(true|false|null|NaN|-?\d+(\.\d+)?([eE][-+]?\d+)?)/.exec(s.slice(i));
      if (!m) fail("Expecting value");
      i += m[0].length;
      if (m[0] in { true: 1, false: 1, null: 1 }) return JSON.parse(m[0]);
      return m[0] === "NaN" ? new F(NaN) : m[2] || m[3] ? new F(Number(m[0])) : small(BigInt(m[0]));
    };
    const v = value();
    space();
    if (i < s.length) fail("Extra data", i, true);
    return v;
  }
  function dumps(py, v, kw = {}) {
    const step =
      kw.indent === undefined || kw.indent === null
        ? null
        : typeof kw.indent === "string"
          ? kw.indent
          : " ".repeat(kw.indent);
    const [comma, colon] = kw.separators ? [...kw.separators] : [step === null ? ", " : ",", ": "];
    const ascii = kw.ensure_ascii !== false;
    const text = (s) => {
      const t = JSON.stringify(s);
      return ascii ? t.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) : t;
    };
    const go = (x, pad) => {
      if (x === null || x === undefined) return "null";
      if (typeof x === "boolean") return String(x);
      if (typeof x === "string") return text(x);
      if (x instanceof Obj && x.plain !== undefined) return go(x.plain, pad);
      if (isNum(x)) return py.repr(x).replace("inf", "Infinity").replace("nan", "NaN");
      const inner = step === null ? "" : pad + step;
      const wrap = (open, list, close) =>
        !list.length
          ? open + close
          : step === null
            ? open + list.join(comma) + close
            : `${open}\n${inner}${list.join(comma + "\n" + inner)}\n${pad}${close}`;
      if (Array.isArray(x))
        return wrap(
          "[",
          x.map((y) => go(y, inner)),
          "]",
        );
      if (x instanceof D) {
        let list = x.list;
        if (kw.sort_keys) list = list.slice().sort((a, b) => py.order(a[0], b[0]));
        return wrap(
          "{",
          list.map(([k, y]) => {
            if (typeof k !== "string" && !isNum(k) && k !== null)
              throw py.err("TypeError", `keys must be str, int, float, bool or None, not ${typeName(k)}`);
            return `${text(typeof k === "string" ? k : k === null ? "null" : typeof k === "boolean" ? String(k) : py.str(k))}${colon}${go(y, inner)}`;
          }),
          "}",
        );
      }
      if (kw.default) return go(py.call(kw.default, [x]), pad);
      throw py.err("TypeError", `Object of type ${typeName(x).split(".").pop()} is not JSON serializable`);
    };
    return go(v, "");
  }

  /* ---------------------------------------------------------------- the library */
  IG.pylib = (sh) => (py) => {
    const { world, host } = sh;
    const vfs = host.vfs;
    const now = () => py.now();
    const o = py.o;
    const at = (p) => VFS.norm(textOf(p && p.path !== undefined ? p.path : p), sh.cwd, sh.home());
    const oserror = (name, no, text, path) =>
      py.err(name, undefined, { args: tuple([no, text]), errno: no, strerror: text, filename: path });
    // [Errno 2] No such file or directory: 'x'
    ERRORS.OSError.attrs.__str__ = Object.assign(
      ([e]) => {
        const a = e.attrs;
        return a.errno
          ? `[Errno ${a.errno}] ${a.strerror}${a.filename !== undefined && a.filename !== null ? ": " + py.repr(a.filename) : ""}`
          : (a.args || []).map((x) => py.str(x)).join(" ");
      },
      { method: true },
    );
    const nofile = (p) => oserror("FileNotFoundError", 2, "No such file or directory", p);
    const denied = (p) => oserror("PermissionError", 13, "Permission denied", p);
    const environ = new D(py, Object.entries(o.env || {}));
    /* The part of a traceback that is in Python's own files: [file, line, function, text, column of the ^^^]. */
    py.lib = (e, rows) => {
      const dir = `${/^\/usr\/local\//.test(o.exe || "") ? "/usr/local" : "/usr"}/lib/python${o.version.split(".").slice(0, 2).join(".")}`;
      for (const [file, line, name, text, col] of rows)
        e.frames.push({
          file: file.startsWith("<") ? file : `${dir}/${file}`,
          name,
          line,
          text: file.startsWith("<") ? "" : text,
          col,
        });
      return e;
    };
    environ.lost = (k) =>
      py.lib(py.err("KeyError", k), [
        py.old(11)
          ? ["os.py", 680, "__getitem__", "        raise KeyError(key) from None"]
          : ["<frozen os>", py.old(12) ? 679 : 685, "__getitem__", ""],
      ]);

    /* -------- files */
    function open(args, kw) {
      const [name, m] = args;
      const mode = m || kw.mode || "r";
      const shown = name && name.path !== undefined ? name.path : name;
      const p = at(name);
      const binary = mode.includes("b");
      if (vfs.isDir(p)) throw oserror("IsADirectoryError", 21, "Is a directory", shown);
      const writes = /[wax+]/.test(mode);
      if (mode.includes("x") && vfs.exists(p)) throw oserror("FileExistsError", 17, "File exists", shown);
      if (!/[wax]/.test(mode) && !vfs.isFile(p)) throw nofile(shown);
      if (writes ? !sh.canWrite(p) : !sh.canRead(p)) throw vfs.isDir(VFS.parent(p)) ? denied(shown) : nofile(shown);
      if (writes && !vfs.isDir(VFS.parent(p))) throw nofile(shown);
      const own = { owner: sh.user, group: host.primaryGroup(sh.user) };
      if (/[wx]/.test(mode)) vfs.write(p, "", vfs.exists(p) ? {} : own);
      if (mode.includes("a") && !vfs.exists(p)) vfs.write(p, "", own);
      // text files: a line may end in \r\n, the program sees \n
      const all = () => {
        const t = vfs.read(p) || "";
        return binary || kw.newline === "" ? t : t.replace(/\r\n?/g, "\n");
      };
      let text = /[wax]/.test(mode) ? "" : all();
      const wrap = (s) => (binary ? bytesOf(s) : s);
      const f = {
        name: shown,
        mode,
        closed: false,
        read: ([n]) => {
          const t = n === undefined || n === null || n < 0 ? text : text.slice(0, n);
          text = text.slice(t.length);
          return wrap(t);
        },
        readline: () => {
          const i = text.indexOf("\n");
          const t = i < 0 ? text : text.slice(0, i + 1);
          text = text.slice(t.length);
          return wrap(t);
        },
        readlines: () => lines(),
        write: ([s]) => {
          if (!writes) throw py.err("OSError", "not writable");
          if (binary !== s instanceof Bytes)
            throw py.err(
              "TypeError",
              binary
                ? `a bytes-like object is required, not '${typeName(s)}'`
                : `write() argument must be str, not ${typeName(s)}`,
            );
          vfs.write(p, textOf(s), { append: true });
          return binary ? s.v.length : s.length;
        },
        writelines: ([l]) => void [...py.iter(l)].forEach((s) => f.write([s])),
        seek: ([n = 0]) => ((text = all().slice(n)), n),
        tell: () => all().length - text.length,
        flush: () => null,
        close: () => void (f.closed = true),
        fileno: () => 3,
        __enter__: () => file,
        __exit__: () => ((f.closed = true), false),
      };
      const lines = () => {
        const list = text.match(/[^\n]*\n|[^\n]+$/g) || [];
        text = "";
        return list.map(wrap);
      };
      const file = thing("_io.TextIOWrapper", f, {
        lines,
        repr: () => `<_io.TextIOWrapper name=${py.repr(shown)} mode='${mode}' encoding='UTF-8'>`,
      });
      return file;
    }
    const stream = (write, name) => {
      const f = {
        write: ([s]) => (write(textOf(s)), textOf(s).length),
        writelines: ([l]) => void [...py.iter(l)].forEach((s) => write(s)),
        flush: () => null,
        isatty: () => !!o.tty,
        fileno: () => (name === "<stdout>" ? 1 : 2),
        reconfigure: () => null,
      };
      f.buffer = { getAttr: (n) => f[n] };
      return thing("_io.TextIOWrapper", f);
    };
    const stdin = () => {
      let text = String(o.stdin || "");
      const lines = () => {
        const l = text.match(/[^\n]*\n|[^\n]+$/g) || [];
        text = "";
        return l;
      };
      const f = {
        read: () => {
          const t = text;
          text = "";
          return t;
        },
        readline: () => {
          const m = /^[^\n]*(\n|$)/.exec(text)[0];
          text = text.slice(m.length);
          return m;
        },
        readlines: lines,
        isatty: () => !!o.tty && !text,
      };
      f.buffer = { getAttr: (n) => (n === "read" ? () => bytesOf(f.read()) : f[n]) };
      return thing("_io.TextIOWrapper", f, { lines });
    };
    /* A command that the program starts, with the program's own environment. o1: {input, cwd, env} */
    const run = (cmd, shell, o1 = {}) => {
      const words = typeof cmd === "string" ? (shell ? null : [cmd]) : [...py.iter(cmd)].map((x) => (x && x.path) ?? x);
      const odd = words && words.find((x) => typeof x !== "string");
      if (odd !== undefined && odd !== null)
        throw py.err("TypeError", `expected str, bytes or os.PathLike object, not ${typeName(odd)}`);
      const env = o1.env ? o1.env.list : environ.list;
      const before = { vars: sh.vars, exported: sh.exported, cwd: sh.cwd };
      if (o1.cwd !== undefined && o1.cwd !== null && !vfs.isDir(at(o1.cwd))) throw nofile(o1.cwd);
      const known = (n) =>
        n.includes("/") ? vfs.isFile(at(n)) : sh.which(n) || (n in IG.commands && host.hasCommand(n));
      if (words && !shell && !known(words[0])) throw nofile(words[0]);
      if (words && !shell && words[0].includes("/") && !sh.canExec(at(words[0]))) throw denied(words[0]);
      try {
        const kept = o1.env ? {} : before.vars;
        sh.vars = Object.assign({}, kept, Object.fromEntries(env.map(([k, v]) => [py.str(k), py.str(v)])));
        sh.exported = new Set(env.map(([k]) => py.str(k)));
        if (o1.cwd !== undefined && o1.cwd !== null) sh.frame.cwd = at(o1.cwd);
        return words && !shell ? sh.runArgv(words, o1.input || "") : sh.runLine(words ? words[0] : cmd, o1.input || "");
      } finally {
        sh.vars = before.vars;
        sh.exported = before.exported;
        sh.frame.cwd = before.cwd;
      }
    };

    /* -------- os */
    const isPath = (x) => vfs.exists(at(x));
    const join = (list) =>
      list
        .map((x) => py.str(x))
        .reduce((a, b) => (b.startsWith("/") ? b : a === "" || a.endsWith("/") ? a + b : a + "/" + b));
    const base = (p) => p.slice(p.lastIndexOf("/") + 1);
    const dirname = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) || "/" : "");
    const splitext = (p) => {
      const m = /^(.*[^/.][^/]*)(\.[^./]*)$|^(.*)$/s.exec(p);
      return m[2] !== undefined ? tuple([m[1], m[2]]) : tuple([p, ""]);
    };
    const osPath = new Module("posixpath", {
      join: (a) => join(a),
      exists: ([p]) => isPath(p),
      lexists: ([p]) => vfs.lexists(at(p)),
      isfile: ([p]) => vfs.isFile(at(p)),
      isdir: ([p]) => vfs.isDir(at(p)),
      islink: ([p]) => vfs.isLink(at(p)),
      isabs: ([p]) => p.startsWith("/"),
      basename: ([p]) => base(p),
      dirname: ([p]) => dirname(p),
      abspath: ([p]) => at(p),
      realpath: ([p]) => vfs.real(at(p)) || at(p),
      normpath: ([p]) => (p.startsWith("/") ? VFS.norm(p, "/") : VFS.norm(p, "/").slice(1) || "."),
      expanduser: ([p]) => p.replace(/^~(?=\/|$)/, sh.home()),
      expandvars: ([p]) => p.replace(/\$(\w+)|\$\{(\w+)\}/g, (m, a, b) => environ.get(a || b) ?? m),
      split: ([p]) => tuple([dirname(p), base(p)]),
      splitext: ([p]) => splitext(p),
      getsize: ([p]) => {
        const n = vfs.node(at(p));
        if (!n) throw nofile(p);
        return vfs.fileSize(n);
      },
      getmtime: ([p]) => {
        const n = vfs.node(at(p));
        if (!n) throw nofile(p);
        return new F(n.mtime / 1000);
      },
      sep: "/",
    });
    const listdir = (p = ".") => {
      const d = at(p);
      if (!vfs.exists(d)) throw nofile(p);
      if (!vfs.isDir(d)) throw oserror("NotADirectoryError", 20, "Not a directory", p);
      if (!sh.canRead(d)) throw denied(p);
      return vfs.children(d).map((c) => c.name);
    };
    const mkdir = (p, parents, ok) => {
      const d = at(p);
      const shown = py.str(p);
      if (vfs.exists(d)) {
        if (ok && vfs.isDir(d)) return null;
        throw oserror("FileExistsError", 17, "File exists", shown);
      }
      if (!parents && !vfs.isDir(VFS.parent(d))) throw nofile(shown);
      let up = VFS.parent(d);
      while (!vfs.exists(up)) up = VFS.parent(up);
      if (!sh.canWrite(up + "/.x")) throw denied(shown);
      vfs.mkdirp(d, { owner: sh.user, group: host.primaryGroup(sh.user), ownParents: true });
      return null;
    };
    const remove = (p) => {
      const d = at(p);
      if (!vfs.lexists(d)) throw nofile(py.str(p));
      if (vfs.isDir(d) && !vfs.isLink(d)) throw oserror("IsADirectoryError", 21, "Is a directory", py.str(p));
      if (!sh.canDelete(d)) throw denied(py.str(p));
      vfs.remove(d);
      return null;
    };
    const stat = (p) => {
      const n = vfs.node(at(p));
      if (!n) throw nofile(py.str(p));
      const u = host.users[n.owner] || { uid: Number(n.owner) || 0 };
      return thing("os.stat_result", {
        st_size: vfs.fileSize(n),
        st_mode: (n.type === "d" ? 0o40000 : 0o100000) | n.mode,
        st_mtime: new F(n.mtime / 1000),
        st_uid: u.uid,
        st_gid: (host.groups[n.group] || { gid: 0 }).gid,
      });
    };
    const uname = () => ({
      sysname: "Linux",
      nodename: host.name,
      release: host.kernel || "5.15.0-1066-aws",
      version: "#73-Ubuntu SMP",
      machine: "x86_64",
    });
    const osModule = () =>
      new Module("os", {
        environ,
        getenv: ([k, or = null]) => environ.get(k) ?? or,
        path: osPath,
        getcwd: () => sh.cwd,
        chdir: ([p]) => {
          if (!vfs.isDir(at(p))) throw nofile(p);
          sh.frame.cwd = at(p);
        },
        listdir: ([p]) => listdir(p),
        scandir: ([p = "."]) =>
          listdir(p).map((n) =>
            thing("posix.DirEntry", {
              name: n,
              path: join([p, n]),
              is_file: () => vfs.isFile(at(join([p, n]))),
              is_dir: () => vfs.isDir(at(join([p, n]))),
              stat: () => stat(join([p, n])),
            }),
          ),
        walk: ([top]) => {
          const out = [];
          const go = (p) => {
            const kids = vfs.children(at(p));
            out.push(
              tuple([p, kids.filter((k) => k.dir).map((k) => k.name), kids.filter((k) => !k.dir).map((k) => k.name)]),
            );
            for (const k of kids.filter((x) => x.dir)) go(join([p, k.name]));
          };
          if (vfs.isDir(at(top))) go(top);
          return out;
        },
        mkdir: ([p]) => mkdir(p),
        makedirs: ([p, , ok], kw) => mkdir(p, true, ok || kw.exist_ok),
        remove: ([p]) => remove(p),
        unlink: ([p]) => remove(p),
        rmdir: ([p]) => {
          if (listdir(p).length) throw oserror("OSError", 39, "Directory not empty", p);
          vfs.remove(at(p));
        },
        rename: ([a, b]) => {
          if (!vfs.lexists(at(a))) throw nofile(a);
          if (!sh.canDelete(at(a)) || !sh.canWrite(at(b))) throw denied(a);
          vfs.rename(at(a), at(b));
        },
        stat: ([p]) => stat(p),
        chmod: ([p, m]) => {
          const n = vfs.node(at(p));
          if (!n) throw nofile(p);
          n.mode = m;
        },
        access: ([p, how]) => isPath(p) && (how === 2 ? sh.canWrite(at(p)) : sh.canRead(at(p))),
        R_OK: 4,
        W_OK: 2,
        X_OK: 1,
        F_OK: 0,
        getpid: () => (sh.job && sh.job.log ? 1 : sh.job ? sh.job.pid : 4243),
        getppid: () => (sh.job && sh.job.log ? 0 : 4242),
        getuid: () => (host.users[sh.user] || { uid: 0 }).uid,
        geteuid: () => (host.users[sh.user] || { uid: 0 }).uid,
        getgid: () => (host.users[sh.user] || { gid: 0 }).gid,
        getlogin: () => sh.user,
        uname: () => thing("posix.uname_result", uname()),
        getloadavg: () => tuple(host.loadavg().map((x) => new F(x))),
        cpu_count: () => host.cpus || 2,
        system: ([c]) => {
          const r = run(c, true);
          if (r.stdout) o.out(r.stdout);
          if (r.stderr) o.err(r.stderr);
          return r.code * 256;
        },
        popen: ([c]) => {
          const r = run(c, true);
          return thing(
            "os._wrap_close",
            { read: () => r.stdout, readlines: () => r.stdout.match(/[^\n]*\n|[^\n]+$/g) || [], close: () => null },
            { lines: () => r.stdout.match(/[^\n]*\n|[^\n]+$/g) || [] },
          );
        },
        _exit: ([c]) => {
          throw py.err("SystemExit", c);
        },
        name: "posix",
        sep: "/",
        linesep: "\n",
        devnull: "/dev/null",
        urandom: ([n]) =>
          new Bytes([...Array(n).keys()].map(() => String.fromCharCode(Math.floor(rand() * 256))).join("")),
      });

    /* -------- chance: the same for the same moment, so that Rewind gives the same screen */
    let seed = U.hash(String(now()) + o.file) >>> 0;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const between = (a, b) => a + Math.floor(rand() * (b - a + 1));

    /* -------- time */
    const when = dates(py, sh);
    const sleep = (s) => {
      if (nv(s) < 0) throw py.err("ValueError", "sleep length must be non-negative");
      py.slept = (py.slept || 0) + nv(s);
      if (o.sleep) o.sleep(nv(s) * 1000);
      return null;
    };
    const zoned = (t) => t + (IG.zone ? (IG.zone(host.tz || "UTC", t).off || 0) * 60e3 : 0);
    const structTime = (ms) => {
      const d = new Date(ms);
      const names = "tm_year tm_mon tm_mday tm_hour tm_min tm_sec tm_wday tm_yday tm_isdst".split(" ");
      return named(
        "time.struct_time",
        names,
        [
          d.getUTCFullYear(),
          d.getUTCMonth() + 1,
          d.getUTCDate(),
          d.getUTCHours(),
          d.getUTCMinutes(),
          d.getUTCSeconds(),
          (d.getUTCDay() + 6) % 7,
          Math.floor((ms - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY) + 1,
          0,
        ],
        { ms, more: { tm_zone: "UTC", tm_gmtoff: 0 } },
      );
    };
    const msOf = (t) => (t.ms !== undefined ? t.ms : Date.UTC(t[0], t[1] - 1, t[2], t[3], t[4], t[5]));
    const stamp = () => now() / 1000 + 0.417;

    /* -------- the network */
    const world_ = (url, method, body) => {
      const r = world.http(url, sh.from(), { method, body });
      return r;
    };
    const why = (e) =>
      /resolve host/.test(e)
        ? "name"
        : /timed? ?out|Timeout/i.test(e)
          ? "timeout"
          : /refused|Couldn't connect/i.test(e)
            ? "refused"
            : "reset";
    /** What listens at name:port: {h, port, ip} or {why, ip}. */
    const service = (name, port) => {
      return world.peer(name === host.name ? "localhost" : name, port, sh.from());
    };
    const connectError = (r, name, port) =>
      r.why === "name"
        ? py.err(errors.gaierror, undefined, {
            args: tuple([-2, "Name or service not known"]),
            errno: -2,
            strerror: "Name or service not known",
          })
        : r.why === "timeout"
          ? oserror("TimeoutError", 110, "Connection timed out")
          : r.why === "unreachable"
            ? oserror("OSError", 113, "No route to host")
            : r.why === "reset"
              ? oserror("ConnectionResetError", 104, "Connection reset by peer")
              : oserror("ConnectionRefusedError", 111, "Connection refused");
    const errors = {
      gaierror: errorClass("gaierror", ERRORS.OSError, "socket"),
      URLError: errorClass("URLError", ERRORS.OSError, "urllib.error"),
      JSONDecodeError: errorClass("JSONDecodeError", ERRORS.ValueError, "json.decoder"),
      SubprocessError: errorClass("SubprocessError", ERRORS.Exception, "subprocess"),
    };
    errors.CalledProcessError = errorClass("CalledProcessError", errors.SubprocessError, "subprocess");
    errors.CalledProcessError.attrs.__str__ = Object.assign(
      ([e]) =>
        `Command '${py.str(e.attrs.cmd)}' ${e.attrs.returncode < 0 ? `died with <Signals.${{ 9: "SIGKILL", 15: "SIGTERM" }[-e.attrs.returncode]}: ${-e.attrs.returncode}>` : `returned non-zero exit status ${e.attrs.returncode}`}.`,
      { method: true },
    );
    errors.TimeoutExpired = errorClass("TimeoutExpired", errors.SubprocessError, "subprocess");
    errors.TimeoutExpired.attrs.__str__ = Object.assign(
      ([e]) => `Command '${py.str(e.attrs.cmd)}' timed out after ${py.str(e.attrs.timeout)} seconds`,
      { method: true },
    );
    errors.gaierror.attrs.__str__ = Object.assign(([e]) => `[Errno ${e.attrs.errno}] ${e.attrs.strerror}`, {
      method: true,
    });
    errors.HTTPError = errorClass("HTTPError", errors.URLError, "urllib.error");
    errors.HTTPError.attrs.__str__ = Object.assign(([e]) => `HTTP Error ${e.attrs.code}: ${e.attrs.reason}`, {
      method: true,
    });
    errors.URLError.attrs.__str__ = Object.assign(([e]) => `<urlopen error ${py.str(e.attrs.reason)}>`, {
      method: true,
    });

    /* -------- regular expressions */
    const FLAGS = {
      I: 2,
      IGNORECASE: 2,
      M: 8,
      MULTILINE: 8,
      S: 16,
      DOTALL: 16,
      X: 64,
      VERBOSE: 64,
      A: 256,
      ASCII: 256,
    };
    // a pattern as Python writes it → as JavaScript wants it (with the flag u)
    const translate = (p, multi) => {
      let out = "";
      let inClass = false;
      for (let i = 0; i < p.length; i++) {
        const c = p[i];
        if (c === "\\") {
          const d = p[++i];
          if (d === undefined) return p; // as wrong as it was
          const letters = "\\p{L}\\p{N}_";
          if (d === "w") out += inClass ? letters : `[${letters}]`;
          else if (d === "W") out += inClass ? "\\W" : `[^${letters}]`;
          else if (d === "A") out += "(?<![\\s\\S])";
          else if (d === "Z") out += "(?![\\s\\S])";
          else if (d === "a") out += "\\x07";
          else out += /[a-zA-Z0-9^$\\.*+?()[\]{}|/]/.test(d) || (inClass && d === "-") ? c + d : d;
          if (inClass && /[wWdDsS]/.test(d) && p[i + 1] === "-" && p[i + 2] !== "]") {
            out += "\\-";
            i++;
          }
          continue;
        }
        if (inClass) {
          if (c === "]") inClass = false;
          out += c === "[" ? "\\[" : c;
          continue;
        }
        if (c === "[") {
          inClass = true;
          out += c;
          if (p[i + 1] === "^") out += p[++i];
          if (p[i + 1] === "]") {
            out += "\\]";
            i++;
          }
        } else if (c === "{") {
          const m = /^\{(\d*)(,?)(\d*)\}/.exec(p.slice(i));
          if (m && (m[1] || m[3])) {
            out += `{${m[1] || 0}${m[2]}${m[3]}}`;
            i += m[0].length - 1;
          } else out += "\\{";
        } else if (c === "}" || c === "]") out += "\\" + c;
        else if (c === "$" && !multi) out += "(?=\\n?(?![\\s\\S]))";
        else if (p.startsWith("(?P<", i)) {
          out += "(?<";
          i += 3;
        } else if (/^\(\?P=\w+\)/.test(p.slice(i))) {
          const [m, name] = /^\(\?P=(\w+)\)/.exec(p.slice(i));
          out += `\\k<${name}>`;
          i += m.length - 1;
        } else if (p.startsWith("(?#", i)) i = p.indexOf(")", i);
        else out += c;
      }
      return out;
    };
    const reError = errorClass("error", ERRORS.Exception, "re");
    const compiled = (p, flags = 0) => {
      if (p && p.re) return p;
      if (typeof p !== "string" && !(p instanceof Bytes))
        throw py.err("TypeError", "first argument must be string or compiled pattern");
      const pattern = p instanceof Bytes ? p.v : p;
      let src = pattern;
      let f = "gud";
      if (/^\(\?([imsxa]+)\)/.test(src)) {
        for (const c of /^\(\?([imsxa]+)\)/.exec(src)[1]) flags |= { i: 2, m: 8, s: 16, x: 64, a: 256 }[c];
        src = src.replace(/^\(\?[imsxa]+\)/, "");
      }
      if (flags & 2) f += "i";
      if (flags & 8) f += "m";
      if (flags & 16) f += "s";
      if (flags & 64)
        src = src
          .replace(/\\([#\s])/g, (m, c) => (c === "#" ? "\u0001" : "\u0002"))
          .replace(/#.*$/gm, "")
          .replace(/\s+/g, "")
          .replace(/\u0001/g, "\\#")
          .replace(/\u0002/g, " ");
      src = translate(src, !!(flags & 8));
      let re;
      try {
        re = new RegExp(src, f);
      } catch (e) {
        const t = pattern;
        const at1 = (what, i) => py.err(reError, `${what} at position ${i}`, { msg: what, pattern: t, pos: i });
        const open1 = (() => {
          const stack = [];
          for (let i = 0; i < t.length; i++) {
            if (t[i] === "\\") i++;
            else if (t[i] === "(") stack.push(i);
            else if (t[i] === ")" && stack.pop() === undefined) return ["unbalanced parenthesis", i];
          }
          return stack.length ? ["missing ), unterminated subpattern", stack.pop()] : null;
        })();
        const lone = /^[*+?]|[(|][*+?]/.exec(t);
        const multiple = /[*+][*+]/.exec(t);
        throw open1
          ? at1(...open1)
          : lone
            ? at1("nothing to repeat", lone.index + lone[0].length - 1)
            : multiple
              ? at1("multiple repeat", multiple.index + 1)
              : t.includes("[") && !/\[[^\]]+\]/.test(t)
                ? at1("unterminated character set", t.indexOf("["))
                : at1("bad escape (end of pattern)", Math.max(0, t.length - 1));
      }
      const once = (s, how) => {
        if (typeof s !== "string" && !(s instanceof Bytes))
          throw py.err(
            "TypeError",
            `expected string or bytes-like object${py.old(11) ? "" : `, got '${typeName(s)}'`}`,
          );
        const text = s instanceof Bytes ? s.v : s;
        const r = new RegExp(how === "fullmatch" ? `(?:${src})(?![\\s\\S])` : src, f.replace("g", how ? "y" : ""));
        const m = r.exec(text);
        return m ? match(m, text) : null;
      };
      const all = (s) => {
        if (typeof s !== "string" && !(s instanceof Bytes))
          throw py.err(
            "TypeError",
            `expected string or bytes-like object${py.old(11) ? "" : `, got '${typeName(s)}'`}`,
          );
        return [...(s instanceof Bytes ? s.v : s).matchAll(re)];
      };
      const methods = {
        pattern: p,
        flags: flags | 32,
        groups: new RegExp(src + "|", f).exec("").length - 1,
        search: ([s]) => once(s),
        match: ([s]) => once(s, "match"),
        fullmatch: ([s]) => once(s, "fullmatch"),
        findall: ([s]) =>
          all(s).map((m) =>
            m.length === 1 ? m[0] : m.length === 2 ? m[1] || "" : tuple(m.slice(1).map((x) => x || "")),
          ),
        finditer: ([s]) =>
          lazy("callable_iterator", function* () {
            for (const m of all(s)) yield match(m, s);
          }),
        split: ([s, n = 0]) => {
          const out = [];
          let from = 0;
          let times = 0;
          for (const m of all(s)) {
            if (n && times++ >= n) break;
            out.push(s.slice(from, m.index), ...m.slice(1).map((x) => x ?? null));
            from = m.index + m[0].length;
          }
          return out.concat(s.slice(from));
        },
        sub: ([to, s, n = 0], kw) => {
          return subbed(to, s, n || kw.count)[0];
        },
        subn: ([to, s, n = 0], kw) => tuple(subbed(to, s, n || kw.count)),
      };
      const subbed = (to, s, max) => {
        let k = 0;
        let from = 0;
        let out = "";
        for (const m of all(s)) {
          if (max && k >= max) break;
          k++;
          out += s.slice(from, m.index);
          from = m.index + m[0].length;
          out +=
            typeof to === "string"
              ? to.replace(/\\g<(\w+)>|\\(\d{1,2})|\\([nrt\\])/g, (x, name, d, e) => {
                  if (e) return { "n": "\n", "r": "\r", "t": "\t", "\\": "\\" }[e];
                  if (d ? d >= m.length : /^\d+$/.test(name) ? name >= m.length : !m.groups || !(name in m.groups))
                    throw d || /^\d+$/.test(name)
                      ? py.err(reError, `invalid group reference ${d || name} at position ${to.indexOf(x) + 1}`)
                      : py.err("IndexError", `unknown group name '${name}'`);
                  return (d ? m[d] : /^\d+$/.test(name) ? m[name] : m.groups[name]) || "";
                })
              : py.str(py.call(to, [match(m, s)]));
        }
        return [out + s.slice(from), k];
      };
      return thing("re.Pattern", methods, {
        re,
        key: () => pattern + flags,
        repr: () => {
          const names = [
            ["IGNORECASE", 2],
            ["MULTILINE", 8],
            ["DOTALL", 16],
            ["VERBOSE", 64],
            ["ASCII", 256],
          ].filter((x) => flags & Number(x[1]));
          return `re.compile(${py.repr(p)}${names.length ? ", " + names.map((x) => "re." + x[0]).join("|") : ""})`;
        },
      });
    };
    const match = (m, s) => {
      const place = (k) => (typeof k === "number" ? m.indices[k] : m.indices.groups[k]) || [-1, -1];
      const group = (k) => {
        const v = typeof k === "number" ? m[k] : m.groups && m.groups[k];
        if (typeof k === "number" ? k >= m.length : !m.groups || !(k in m.groups))
          throw py.err("IndexError", "no such group");
        return v === undefined ? null : v;
      };
      return thing(
        "re.Match",
        {
          group: (a) => (a.length < 2 ? group(a[0] || 0) : tuple(a.map(group))),
          groups: ([or = null]) => tuple(m.slice(1).map((x) => x ?? or)),
          groupdict: ([or = null]) =>
            new D(
              py,
              Object.entries(m.groups || {}).map(([k, v]) => [k, v ?? or]),
            ),
          start: ([k = 0]) => (group(k), place(k)[0]),
          end: ([k = 0]) => (group(k), place(k)[1]),
          span: ([k = 0]) => (group(k), tuple(place(k))),
          string: s,
          lastindex: m.length > 1 ? m.length - 1 : null,
        },
        {
          getItem: group,
          repr: () => `<re.Match object; span=(${m.index}, ${m.index + m[0].length}), match=${py.repr(m[0])}>`,
        },
      );
    };

    /* -------- processes */
    const processes = () => {
      const PIPE = -1;
      const STDOUT = -2;
      const start = (args, kw) => {
        const cmd = args[0] ?? kw.args;
        const text = kw.text || kw.universal_newlines || kw.encoding;
        const wrap = (s) => (text ? s : bytesOf(s));
        const fed = (input) => {
          if (input !== undefined && input !== null) {
            if (text ? typeof input !== "string" : !(input instanceof Bytes))
              throw text
                ? py.err("AttributeError", `'${typeName(input)}' object has no attribute 'encode'`)
                : py.err("TypeError", `memoryview: a bytes-like object is required, not '${typeName(input)}'`);
            return textOf(input);
          }
          return kw.stdin && kw.stdin.attrs && kw.stdin.attrs.read ? textOf(py.call(kw.stdin.attrs.read, [])) : "";
        };
        // what it wrote goes where the caller wants it: a pipe, a file, /dev/null or the terminal
        const share = (r) => {
          const both = kw.stderr === STDOUT;
          const out = r.stdout + (both ? r.stderr : "");
          const send = (to, s, plain) => {
            if (to === undefined || to === null) plain(s);
            else if (typeof to !== "number")
              py.call(py.attr(to, "write"), [to.attrs.mode && to.attrs.mode.includes("b") ? bytesOf(s) : s]);
            return to === PIPE ? wrap(s) : null;
          };
          return [
            send(kw.stdout, out, (s) => s && o.out(s)),
            both ? null : send(kw.stderr, r.stderr, (s) => s && o.err(s)),
          ];
        };
        return {
          cmd,
          wrap,
          share,
          run: (input) => run(cmd, kw.shell, { input: fed(input), cwd: kw.cwd, env: kw.env, exe: kw.executable }),
        };
      };
      const failed = (cmd, code, output, stderr) =>
        py.err(errors.CalledProcessError, undefined, {
          returncode: code,
          cmd,
          output,
          stdout: output,
          stderr,
          args: tuple([code, cmd]),
        });
      const Completed = Object.assign(
        new Class("CompletedProcess", [], {
          __init__: method(
            ([self, args, returncode, stdout], kw) =>
              void Object.assign(self.attrs, {
                args,
                returncode,
                stdout: stdout ?? kw.stdout ?? null,
                stderr: kw.stderr ?? null,
              }),
          ),
          check_returncode: method(([self]) => {
            const { args: c, returncode: n, stdout: a, stderr: b } = self.attrs;
            if (n) throw failed(c, n, a, b);
          }),
          __repr__: method(([self]) => {
            const { args: c, returncode: n, stdout: a, stderr: b } = self.attrs;
            const parts = [`args=${py.repr(c)}`, `returncode=${n}`];
            if (a !== null) parts.push(`stdout=${py.repr(a)}`);
            if (b !== null) parts.push(`stderr=${py.repr(b)}`);
            return `CompletedProcess(${parts.join(", ")})`;
          }),
        }),
        { module: "subprocess" },
      );
      const go = (args, kw) => {
        if (kw.capture_output) {
          if (kw.stdout !== undefined || kw.stderr !== undefined)
            throw py.err("ValueError", "stdout and stderr arguments may not be used with capture_output.");
          kw = Object.assign({}, kw, { stdout: PIPE, stderr: PIPE });
        }
        const p = start(args, kw);
        const t0 = sh.now ? sh.now() : 0;
        const r = p.run(kw.input);
        const [stdout, stderr] = p.share(r);
        const limit = kw.timeout ?? null;
        const spent = (sh.now ? sh.now() - t0 : 0) + (r.ms || 0);
        if (limit !== null && spent > nv(limit) * 1000)
          throw py.err(errors.TimeoutExpired, undefined, {
            cmd: p.cmd,
            timeout: limit,
            output: stdout,
            stderr,
            args: tuple([p.cmd, limit]),
          });
        if (kw.check && r.code) throw failed(p.cmd, r.code, stdout, stderr);
        return py.call(Completed, [p.cmd, r.code], { stdout, stderr });
      };
      const Popen = Object.assign(
        new Class("Popen", [], {
          __init__: method(([self, ...args], kw) => {
            const p = start(args, kw);
            Object.assign(self.attrs, {
              args: p.cmd,
              pid: 4300 + (py.children = (py.children || 0) + 1),
              returncode: null,
            });
            let fed;
            const finish = (input) => {
              if (self.result) return self.result;
              const r = p.run(input ?? fed);
              const [stdout, stderr] = p.share(r);
              self.result = { stdout, stderr, code: r.code };
              return self.result;
            };
            self.finish = finish;
            if (kw.stdin === PIPE)
              self.attrs.stdin = thing("_io.TextIOWrapper", {
                write: ([s]) => (
                  (fed = fed === undefined ? s : fed instanceof Bytes ? new Bytes(fed.v + s.v) : fed + s),
                  s.length ?? s.v.length
                ),
                flush: () => null,
                close: () => null,
              });
            else {
              self.attrs.stdin = null;
              finish();
            }
            for (const n of ["stdout", "stderr"]) {
              if (kw[n] !== PIPE) {
                self.attrs[n] = null;
                continue;
              }
              let rest = null;
              const all = () => (rest === null ? (rest = finish()[n]) : rest);
              const cutAt = (k) => {
                const s = all();
                const [a, b] =
                  s instanceof Bytes
                    ? [new Bytes(s.v.slice(0, k)), new Bytes(s.v.slice(k))]
                    : [s.slice(0, k), s.slice(k)];
                rest = b;
                return a;
              };
              const plain = () => (all() instanceof Bytes ? all().v : all());
              const line = () => cutAt(plain().includes("\n") ? plain().indexOf("\n") + 1 : plain().length);
              const f = {
                read: ([k]) => cutAt(k === undefined || k === null || k < 0 ? plain().length : k),
                readline: line,
                readlines: () => [...rows()],
                close: () => null,
              };
              const rows = function* () {
                while (plain()) yield line();
              };
              self.attrs[n] = thing(
                kw.text || kw.universal_newlines || kw.encoding ? "_io.TextIOWrapper" : "_io.BufferedReader",
                f,
                { lines: rows },
              );
            }
          }),
          communicate: method(([self, input], kw) => {
            const r = self.finish(input ?? kw.input);
            self.attrs.returncode = r.code;
            return tuple([r.stdout, r.stderr]);
          }),
          wait: method(([self]) => (self.attrs.returncode = self.finish().code)),
          poll: method(([self]) => (self.attrs.returncode = self.finish().code)),
          terminate: method(() => null),
          kill: method(() => null),
          send_signal: method(() => null),
          __enter__: method(([self]) => self),
          __exit__: method(([self]) => void (self.attrs.returncode = self.finish().code)),
          __repr__: method(
            ([self]) => `<Popen: returncode: ${py.repr(self.attrs.returncode)} args: ${py.repr(self.attrs.args)}>`,
          ),
        }),
        { module: "subprocess" },
      );
      return new Module("subprocess", {
        run: go,
        Popen,
        CompletedProcess: Completed,
        call: (a, kw) => go(a, kw).attrs.returncode,
        check_call: (a, kw) => (go(a, Object.assign({}, kw, { check: true })), 0),
        check_output: (a, kw) => go(a, Object.assign({}, kw, { check: true, stdout: PIPE })).attrs.stdout,
        getoutput: ([c]) => {
          const r = run(c, true);
          return (r.stdout + r.stderr).replace(/\n$/, "");
        },
        getstatusoutput: ([c]) => {
          const r = run(c, true);
          return tuple([r.code, (r.stdout + r.stderr).replace(/\n$/, "")]);
        },
        PIPE,
        STDOUT,
        DEVNULL: -3,
        SubprocessError: errors.SubprocessError,
        CalledProcessError: errors.CalledProcessError,
        TimeoutExpired: errors.TimeoutExpired,
      });
    };

    /* -------- argparse and logging (sim/pytools.js) */
    const kit = {
      out: (x) => o.out(x),
      err: (x) => o.err(x),
      file: o.file || "<stdin>",
      prog: () => base(kit.argv(true)[0] || ""),
      argv: (whole) => {
        const list = [...py.load("sys").attrs.argv];
        return whole ? list : list.slice(1);
      },
      sys: (n) => py.load("sys").attrs[n],
      open: (a, kw) => open(a, kw),
      path: (p) => at(p),
      now: () => now(),
      time: (ms) => zoned(ms),
      strftime: (f, t) => IG.strftime(f, t),
      pid: () => o.pid || (sh.inside ? 1 : 4211),
      syslog: (text, level) =>
        host.journal && host.journal(base(o.argv[0] || "python3"), text, level >= 40 ? 3 : level >= 30 ? 4 : 6),
    };

    /* -------- pathlib */
    const path = (p) => {
      const kids = (list) => list.map((n) => path(join([p === "." ? "" : p, n]).replace(/^\.\//, "")));
      const self = thing(
        "pathlib.PosixPath",
        {
          read_text: () => textOf(open([p], {}).attrs.read([])),
          read_bytes: () => bytesOf(open([p], {}).attrs.read([])),
          write_text: ([t]) => open([p, "w"], {}).attrs.write([t]),
          exists: () => isPath(p),
          is_file: () => vfs.isFile(at(p)),
          is_dir: () => vfs.isDir(at(p)),
          mkdir: (a, kw) => mkdir(p, kw.parents, kw.exist_ok),
          unlink: (a, kw) => (kw.missing_ok && !isPath(p) ? null : remove(p)),
          iterdir: () => kids(listdir(p)),
          glob: ([pat]) => kids(globbed(pat, at(p))),
          rglob: ([pat]) => kids(globbed("**/" + pat, at(p))),
          open: ([m], kw) => open([p, m], kw),
          resolve: () => path(vfs.real(at(p)) || at(p)),
          absolute: () => path(at(p)),
          joinpath: (a) => path(join([p].concat(a.map((x) => x.path ?? x)))),
          stat: () => stat(p),
          with_suffix: ([s]) => path(splitext(p)[0] + s),
          as_posix: () => p,
          name: base(p),
          stem: splitext(base(p))[0],
          suffix: splitext(base(p))[1],
          parts: tuple(p.split("/").map((x, i) => (i || x ? x : "/"))),
        },
        {
          path: p,
          text: () => p,
          repr: () => `PosixPath(${py.repr(p)})`,
          equals: (x) => !!x && x.path === p,
          order: (x) => (p < x.path ? -1 : p > x.path ? 1 : 0),
          operate: (op, x) => (op === "/" ? path(join([p, x.path ?? x])) : undefined),
        },
      );
      const get = self.getAttr;
      self.getAttr = (n) => (n === "parent" ? path(dirname(p) || ".") : get(n));
      return self;
    };
    function globbed(pat, from) {
      const out = [];
      const walk = (dir, parts, pre) => {
        const [head, ...rest] = parts;
        if (head === "**") {
          walk(dir, rest, pre);
          for (const k of vfs.children(dir)) if (k.dir) walk(k.path, parts, pre + k.name + "/");
          return;
        }
        if (!/[*?[]/.test(head)) {
          const p = VFS.norm(head, dir);
          if (rest.length ? vfs.isDir(p) : vfs.exists(p))
            return void (rest.length ? walk(p, rest, pre + head + "/") : out.push(pre + head));
          return;
        }
        const re = IG.bash.globRe(head);
        for (const k of vfs.isDir(dir) ? vfs.children(dir) : [])
          if (re.test(k.name) && (!k.name.startsWith(".") || head.startsWith(".")))
            rest.length ? k.dir && walk(k.path, rest, pre + k.name + "/") : out.push(pre + k.name);
      };
      walk(pat.startsWith("/") ? "/" : from, pat.replace(/^\//, "").split("/"), pat.startsWith("/") ? "/" : "");
      return out;
    }

    /* -------- web servers */
    const web = IG.pyweb(py, sh, {
      thing,
      dumps: (v, kw) => dumps(py, v, kw),
      loads: (t) => loads(py, t, errors.JSONDecodeError),
      errorClass,
      zoned,
      open,
      at,
      oserror,
    });
    const third = (name, make) => () => {
      const pkg = (PACKAGES[name] || name).toLowerCase();
      return installed(pkg) ? make() : null;
    };
    const installed = (pkg) => o.installed(pkg);

    /* -------- redis */
    const redisModule = () => {
      const errs = {};
      errs.RedisError = errorClass("RedisError", ERRORS.Exception, "redis.exceptions");
      errs.ConnectionError = errorClass("ConnectionError", errs.RedisError, "redis.exceptions");
      errs.TimeoutError = errorClass("TimeoutError", errs.RedisError, "redis.exceptions");
      errs.ResponseError = errorClass("ResponseError", errs.RedisError, "redis.exceptions");
      errs.AuthenticationError = errorClass("AuthenticationError", errs.ConnectionError, "redis.exceptions");
      const client = (a, kw) => {
        const name = kw.host ?? a[0] ?? "localhost";
        const port = Number(kw.port ?? a[1] ?? 6379);
        const wrap = (v) =>
          v === null || v === undefined ? null : kw.decode_responses ? String(v) : bytesOf(String(v));
        const db = () => {
          const r = service(name, port);
          if (r.why)
            throw py.err(
              errs.ConnectionError,
              r.why === "name"
                ? `Error -2 connecting to ${name}:${port}. Name or service not known.`
                : r.why === "timeout"
                  ? "Timeout connecting to server"
                  : `Error 111 connecting to ${name}:${port}. Connection refused.`,
            );
          return r.h;
        };
        const text = (v) => (v instanceof Bytes ? textOf(v) : py.str(v));
        const me = { db: Number(kw.db ?? a[2] ?? 0) };
        /** A command of Redis: its answer, or the exception that redis-py makes of an error. */
        const ask = (...words) => {
          const h = db();
          if (kw.password !== undefined && kw.password !== null && !me.password) {
            const r = IG.redis.call(h, ["AUTH", text(kw.password)], me);
            if (r.error) throw py.err(errs.AuthenticationError, r.error.replace(/^(ERR|WRONGPASS) /, ""));
          }
          const r = IG.redis.call(h, words.map(text), me);
          if (r && r.error)
            throw py.err(
              r.error.startsWith("NOAUTH") ? errs.AuthenticationError : errs.ResponseError,
              r.error.replace(/^(ERR|NOAUTH) /, ""),
            );
          return r && r.ok ? r.ok : r;
        };
        const back = (r) => (Array.isArray(r) ? r.map(back) : typeof r === "string" ? wrap(r) : r);
        const pairs = (r) =>
          new D(
            py,
            Array.from({ length: r.length / 2 }, (_, i) => [wrap(r[2 * i]), wrap(r[2 * i + 1])]),
          );
        const yes = (r) => r === "OK" || r === 1 || r === true;
        // most methods are the command of the same name with the same arguments
        const same = Object.fromEntries(
          "get getset getdel append strlen mget incrby decrby exists ttl pttl llen lpush rpush lrem lindex lrange sadd srem scard smembers hget hmget hdel hlen hkeys hvals zrem zcard zrank dbsize publish echo"
            .split(" ")
            .map((n) => [n, (args) => back(ask(n, ...args.flatMap((v) => (isList(v) ? [...v] : [v]))))]),
        );
        const isList = (v) =>
          Array.isArray(v) || (v && typeof v === "object" && !(v instanceof Bytes) && !!v[Symbol.iterator]);
        return thing(
          "redis.client.Redis",
          Object.assign(same, {
            ping: () => (ask("PING"), true),
            set: ([k, v], q) => {
              const o = [];
              if (q.ex) o.push("EX", q.ex);
              if (q.px) o.push("PX", q.px);
              if (q.nx) o.push("NX");
              if (q.xx) o.push("XX");
              return yes(ask("SET", k, v, ...o)) || null;
            },
            setex: ([k, s, v]) => yes(ask("SETEX", k, s, v)),
            setnx: ([k, v]) => yes(ask("SETNX", k, v)),
            mset: ([m]) => yes(ask("MSET", ...m.list.flat())),
            incr: ([k, n = 1], q) => ask("INCRBY", k, q.amount ?? n),
            decr: ([k, n = 1], q) => ask("DECRBY", k, q.amount ?? n),
            delete: (keys) => ask("DEL", ...keys),
            keys: ([p = "*"]) => back(ask("KEYS", p)),
            scan_iter: ([p = "*"], q) => back(ask("KEYS", q.match ?? p)),
            expire: ([k, s]) => yes(ask("EXPIRE", k, s)),
            persist: ([k]) => yes(ask("PERSIST", k)),
            type: ([k]) => wrap(ask("TYPE", k)),
            rename: ([k, to]) => yes(ask("RENAME", k, to)),
            lpop: ([k]) => wrap(ask("LPOP", k)),
            rpop: ([k]) => wrap(ask("RPOP", k)),
            sismember: ([k, m]) => ask("SISMEMBER", k, m),
            hset: ([k, f, v], q) => ask("HSET", k, ...(q.mapping ? q.mapping.list.flat() : [f, v])),
            hexists: ([k, f]) => yes(ask("HEXISTS", k, f)),
            hgetall: ([k]) => pairs(ask("HGETALL", k)),
            hincrby: ([k, f, n = 1]) => ask("HINCRBY", k, f, n),
            zadd: ([k, m]) => ask("ZADD", k, ...m.list.flatMap(([n, s]) => [s, n])),
            zincrby: ([k, by, n]) => new F(Number(ask("ZINCRBY", k, by, n))),
            zscore: ([k, n]) => {
              const s = ask("ZSCORE", k, n);
              return s === null ? null : new F(Number(s));
            },
            zrange: ([k, x, y], q) => {
              const r = ask("ZRANGE", k, x, y, ...(q.desc ? ["REV"] : []), ...(q.withscores ? ["WITHSCORES"] : []));
              if (!q.withscores) return back(r);
              return Array.from({ length: r.length / 2 }, (_, i) =>
                tuple([wrap(r[2 * i]), new F(Number(r[2 * i + 1]))]),
              );
            },
            flushall: () => yes(ask("FLUSHALL")),
            flushdb: () => yes(ask("FLUSHDB")),
            info: () =>
              new D(
                py,
                ask("INFO")
                  .split("\r\n")
                  .filter((l) => /^\w+:/.test(l))
                  .map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1)])
                  .map(([k, v]) => [k, /^\d+$/.test(v) ? Number(v) : v]),
              ),
            close: () => null,
          }),
        );
      };
      const cls = Object.assign(new Class("Redis"), { module: "redis.client", make: client });
      cls.attrs.from_url = ([url], kw) => {
        const m = /^redis:\/\/(?:[^@]*@)?([^:/]+)(?::(\d+))?/.exec(url) || [];
        return client([], Object.assign({ host: m[1], port: Number(m[2] || 6379) }, kw));
      };
      const exceptions = new Module("redis.exceptions", errs);
      return new Module(
        "redis",
        Object.assign(
          { Redis: cls, StrictRedis: cls, from_url: cls.attrs.from_url, exceptions, __version__: "5.2.0" },
          errs,
        ),
      );
    };

    /* -------- PostgreSQL */
    const postgres = (name) => {
      const errs = {};
      errs.Error = errorClass("Error", ERRORS.Exception, name);
      errs.DatabaseError = errorClass("DatabaseError", errs.Error, name);
      errs.OperationalError = errorClass("OperationalError", errs.DatabaseError, name);
      errs.ProgrammingError = errorClass("ProgrammingError", errs.DatabaseError, name);
      errs.IntegrityError = errorClass("IntegrityError", errs.DatabaseError, name);
      const value = (v, type) =>
        v === null || v === undefined
          ? null
          : typeof v === "number" && !Number.isInteger(v)
            ? new F(v)
            : /timestamp/.test(type || "") && typeof v === "string"
              ? v
              : v;
      const lit = (v) =>
        v === null
          ? "NULL"
          : isNum(v)
            ? typeof v === "boolean"
              ? String(v)
              : py.str(v)
            : `'${py.str(v).replace(/'/g, "''")}'`;
      const connect = ([dsn], kw) => {
        const c = Object.assign({}, kw);
        if (dsn && /^postgres(ql)?:\/\//.test(dsn)) {
          const m = /^postgres(?:ql)?:\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/?]*)(?::(\d+))?(?:\/([^?]*))?/.exec(dsn);
          Object.assign(c, { user: m[1], password: m[2], host: m[3], port: m[4], dbname: m[5] });
        } else if (dsn) for (const [, k, v] of dsn.matchAll(/(\w+)=('[^']*'|\S+)/g)) c[k] = v.replace(/^'|'$/g, "");
        const env = Object.fromEntries(environ.list);
        const user = c.user || env.PGUSER || sh.user;
        const r = IG.pg.connect(world, host, {
          host: c.host || env.PGHOST,
          port: c.port || env.PGPORT || "5432",
          user,
          db: c.dbname || c.database || env.PGDATABASE || user,
          password: c.password,
          osUser: sh.user,
          env,
          home: sh.home(),
          vfs,
        });
        if (r.err) throw py.err(errs.OperationalError, r.err + "\n");
        const { conn } = r;
        const cursor = () => {
          let rows = [];
          let cols = [];
          const run1 = (sql, args) => {
            let n = 0;
            const text =
              args === undefined || args === null
                ? sql
                : sql.replace(/%%|%s|%\((\w+)\)s/g, (m, k) => (m === "%%" ? "%" : lit(k ? args.get(k) : args[n++])));
            for (const x of IG.pg.run(conn, text)) {
              if (x.error)
                throw py.err(
                  /duplicate key|violates/.test(x.error) ? errs.IntegrityError : errs.ProgrammingError,
                  `${x.error}\n`,
                );
              rows = (x.rows || []).map((row) => tuple(row.map((v) => value(v))));
              cols = x.cols || [];
            }
            self.attrs.rowcount = rows.length;
            self.attrs.description = cols.length
              ? cols.map((k) => tuple([typeof k === "string" ? k : k.name, null]))
              : null;
            return self;
          };
          const self = thing(
            `${name}.extensions.cursor`,
            {
              execute: ([sql, args]) => (run1(sql, args), name === "psycopg" ? self : null),
              executemany: ([sql, list]) => void [...py.iter(list)].forEach((a) => run1(sql, a)),
              fetchall: () => rows.splice(0),
              fetchone: () => rows.shift() || null,
              fetchmany: ([n = 1]) => rows.splice(0, n),
              close: () => null,
              rowcount: 0,
              description: null,
              __enter__: () => self,
              __exit__: () => false,
            },
            { lines: () => rows.splice(0) },
          );
          return self;
        };
        const self = thing(`${name}.extensions.connection`, {
          cursor,
          execute: ([sql, args]) => py.call(cursor().attrs.execute, [sql, args]),
          commit: () => null,
          rollback: () => null,
          close: () => null,
          autocommit: false,
          __enter__: () => self,
          __exit__: () => false,
        });
        return self;
      };
      return new Module(
        name,
        Object.assign({ connect, extras: new Module(name + ".extras"), __version__: "2.9.10" }, errs),
      );
    };

    /* -------- requests */
    const requestsModule = () => {
      const errs = { RequestException: errorClass("RequestException", ERRORS.OSError, "requests.exceptions") };
      errs.ConnectionError = errorClass("ConnectionError", errs.RequestException, "requests.exceptions");
      errs.Timeout = errorClass("Timeout", errs.RequestException, "requests.exceptions");
      errs.ConnectTimeout = errorClass("ConnectTimeout", errs.ConnectionError, "requests.exceptions");
      errs.HTTPError = errorClass("HTTPError", errs.RequestException, "requests.exceptions");
      const call =
        (method) =>
        ([url], kw) => {
          const query = kw.params
            ? (url.includes("?") ? "&" : "?") +
              kw.params.list
                .map((e) => [...e].map((x) => encodeURIComponent(py.str(x)).replace(/%20/g, "+")).join("="))
                .join("&")
            : "";
          const body =
            kw.json !== undefined
              ? dumps(py, kw.json)
              : typeof kw.data === "string"
                ? kw.data
                : kw.data instanceof D
                  ? kw.data.list.map(([k, v]) => `${py.str(k)}=${py.str(v)}`).join("&")
                  : "";
          const r = world_(url + query, method, body);
          const m = /^(https?):\/\/([^/:]+)(?::(\d+))?([^?#]*)/.exec(url) || [];
          const port = m[3] || (m[1] === "https" ? 443 : 80);
          if (r.error) {
            const w = why(r.error);
            const text =
              w === "name"
                ? `<urllib3.connection.HTTPConnection object at 0x7f3b2c1d4e50>: Failed to resolve '${m[2]}' ([Errno -2] Name or service not known)`
                : `<urllib3.connection.HTTPConnection object at 0x7f3b2c1d4e50>: Failed to establish a new connection: [Errno 111] Connection refused`;
            throw py.err(
              w === "timeout" ? errs.ConnectTimeout : errs.ConnectionError,
              `HTTPConnectionPool(host='${m[2]}', port=${port}): Max retries exceeded with url: ${m[4] || "/"} (Caused by NewConnectionError("${text}"))`,
            );
          }
          const res = {
            status_code: r.status,
            ok: r.status < 400,
            text: String(r.body || ""),
            content: bytesOf(String(r.body || "")),
            url: url + query,
            reason: r.status === 200 ? "OK" : "",
            headers: new D(py, [
              ["Content-Type", r.type || "text/html"],
              ["Server", r.server || "nginx"],
            ]),
            json: () => loads(py, String(r.body || ""), errors.JSONDecodeError),
            raise_for_status: () => {
              if (r.status >= 400)
                throw py.err(
                  errs.HTTPError,
                  `${r.status} ${r.status < 500 ? "Client" : "Server"} Error: ${{ 404: "NOT FOUND", 500: "INTERNAL SERVER ERROR", 502: "Bad Gateway", 503: "Service Unavailable" }[r.status] || ""} for url: ${url}`,
                );
              return null;
            },
            elapsed: when.delta(12),
            close: () => null,
          };
          return thing("requests.models.Response", res, {
            repr: () => `<Response [${r.status}]>`,
            truth: r.status < 400,
          });
        };
      const all = Object.fromEntries(
        ["get", "post", "put", "delete", "patch", "head"].map((k) => [k, call(k.toUpperCase())]),
      );
      const session = () =>
        thing(
          "requests.sessions.Session",
          Object.assign(
            { headers: new D(py), close: () => null, __enter__: () => session(), __exit__: () => false },
            all,
          ),
        );
      return new Module(
        "requests",
        Object.assign(
          { Session: session, exceptions: new Module("requests.exceptions", errs), __version__: "2.32.3" },
          all,
          errs,
        ),
      );
    };

    /* -------- the rest of the standard library */
    const gcd = (a, b) => {
      let [x, y] = [a, b].map((v) => (isNum(v) ? BigInt(v) : 0n)).map((v) => (v < 0n ? -v : v));
      while (y) [x, y] = [y, x % y];
      return small(x);
    };
    /** Makes a class of tuples with names: collections.namedtuple(), class P(NamedTuple). */
    const tupleClass = (cls, fields, or = {}) => {
      const make = (values) => {
        const v = named(cls.name, fields, values, { nt: cls });
        v.more = {
          _fields: tuple(fields),
          _asdict: () =>
            new D(
              py,
              fields.map((k, i) => [k, v[i]]),
            ),
          _replace: (a, kw) => {
            const no = Object.keys(kw).filter((k) => !fields.includes(k));
            if (no.length) throw py.err("ValueError", `Got unexpected field names: ${py.repr(no)}`);
            return make(fields.map((k, i) => (k in kw ? kw[k] : v[i])));
          },
        };
        // the methods of class P(NamedTuple)
        for (const [k, f] of Object.entries(cls.attrs))
          if (f instanceof Fn) v.more[k] = new P.Bound(f, v);
          else if (f && f.property)
            Object.defineProperty(v.more, k, { get: () => py.call(f.property, [v]), configurable: true });
        return v;
      };
      cls.make = (a, kw) => {
        const f = new Fn({ name: "__new__", qual: `${cls.name}.__new__`, params: [], body: [] });
        const given = fields.map((k, i) => (i < a.length ? a[i] : k in kw ? kw[k] : or[k]));
        const lost = fields.filter((k, i) => given[i] === undefined);
        if (a.length > fields.length || lost.length || Object.keys(kw).some((k) => !fields.includes(k)))
          py.call(
            Object.assign(f, {
              params: [{ name: "_cls" }].concat(fields.map((k) => (k in or ? { name: k, value: or[k] } : { name: k }))),
            }),
            [cls].concat(a),
            kw,
          );
        return make(given);
      };
      cls.test = (v) => v instanceof T && v.nt === cls;
      Object.assign(cls.attrs, {
        _fields: tuple(fields),
        _make: ([l]) => make([...py.iter(l)]),
        _field_defaults: new D(py, Object.entries(or)),
        __match_args__: tuple(fields),
      });
      return cls;
    };
    const pairs = (q, kw) => U.query(q).filter((e) => e[1] !== "" || kw.keep_blank_values);
    const std = {
      "os": osModule,
      "os.path": () => osPath,
      "sys": () =>
        new Module("sys", {
          argv: o.argv.slice(),
          exit: ([c]) => {
            throw py.err("SystemExit", c === undefined ? undefined : c);
          },
          stdin: stdin(),
          stdout: stream((x) => o.out(x), "<stdout>"),
          stderr: stream((x) => o.err(x), "<stderr>"),
          version: `${o.version} (main, Sep 11 2024, 15:47:36) [GCC 12.2.0]`,
          version_info: named(
            "sys.version_info",
            ["major", "minor", "micro", "releaselevel", "serial"],
            [...o.version.split(".").map(Number), "final", 0],
          ),
          platform: "linux",
          path: [dirname(o.file) || ""].concat(o.sites || []),
          executable: o.exe || "/usr/bin/python3",
          maxsize: 9223372036854775807n,
          modules: new D(py),
          byteorder: "little",
          getsizeof: ([v]) => 49 + (typeof v === "string" ? v.length : 8),
          getrecursionlimit: () => 1000,
          setrecursionlimit: () => null,
          exc_info: () =>
            py.handling
              ? tuple([py.handling.obj.cls, py.handling.obj, { typeName: "traceback", trace: py.handling }])
              : tuple([null, null, null]),
          intern: ([s]) => s,
          prefix: o.exe && /^\/usr\/local\//.test(o.exe) ? "/usr/local" : "/usr",
          flags: thing("sys.flags", { debug: 0, verbose: 0 }),
          implementation: thing("types.SimpleNamespace", { name: "cpython" }),
          getdefaultencoding: () => "utf-8",
          stdlib_module_names: new S(py, STDLIB),
        }),
      "time": () =>
        new Module("time", {
          time: () => new F(stamp()),
          time_ns: () => Math.floor(now() * 1e6),
          sleep: ([s]) => sleep(s),
          strftime: ([f, t]) => IG.strftime(f, t ? msOf(t) : zoned(now())),
          strptime: ([s, f]) => structTime(py.call(py.attr(when.module().attrs.datetime, "strptime"), [s, f]).ms),
          asctime: ([t]) => IG.strftime("%a %b %e %T %Y", t ? msOf(t) : zoned(now())),
          struct_time: new Class("struct_time"),
          timezone: 0,
          localtime: ([t]) => structTime(zoned(t === undefined ? now() : nv(t) * 1000)),
          gmtime: ([t]) => structTime(t === undefined ? now() : nv(t) * 1000),
          mktime: ([t]) => new F((msOf(t) - (zoned(msOf(t)) - msOf(t))) / 1000),
          ctime: ([t]) => IG.strftime("%a %b %e %T %Y", zoned(t === undefined ? now() : nv(t) * 1000)),
          perf_counter: () => new F(((now() % 1e7) + (py.ticks = (py.ticks || 0) + 0.21)) / 1000),
          monotonic: () => new F(((now() % 1e7) + (py.ticks = (py.ticks || 0) + 0.21)) / 1000),
          process_time: () => new F(0.02),
          tzname: tuple(["UTC", "UTC"]),
        }),
      "datetime": when.module,
      "json": () =>
        new Module("json", {
          dumps: ([v], kw) => dumps(py, v, kw),
          loads: ([t]) => loads(py, textOf(t), errors.JSONDecodeError),
          dump: ([v, f], kw) => void py.call(py.attr(f, "write"), [dumps(py, v, kw)]),
          load: ([f]) => loads(py, textOf(py.call(py.attr(f, "read"), [])), errors.JSONDecodeError),
          JSONDecodeError: errors.JSONDecodeError,
        }),
      "random": () =>
        new Module("random", {
          random: () => new F(rand()),
          randint: ([a, b]) => between(a, b),
          randrange: ([a, b, s = 1]) =>
            b === undefined ? between(0, a - 1) : a + s * between(0, Math.ceil((b - a) / s) - 1),
          uniform: ([a, b]) => new F(nv(a) + rand() * (nv(b) - nv(a))),
          choice: ([l]) => {
            const all = typeof l === "string" ? [...l] : [...py.iter(l)];
            if (!all.length) throw py.err("IndexError", "Cannot choose from an empty sequence");
            return all[between(0, all.length - 1)];
          },
          choices: ([l], kw) => [...Array(kw.k || 1).keys()].map(() => [...py.iter(l)][between(0, l.length - 1)]),
          shuffle: ([l]) => {
            for (let i = l.length - 1; i > 0; i--) {
              const j = between(0, i);
              [l[i], l[j]] = [l[j], l[i]];
            }
          },
          sample: ([l, k]) => {
            const all = [...py.iter(l)];
            return [...Array(k ?? 1).keys()].map(() => all.splice(between(0, all.length - 1), 1)[0]);
          },
          seed: ([n = 0]) => void (seed = U.hash(py.str(n)) >>> 0),
        }),
      "math": () => {
        const f = (g) => (a) => {
          for (const x of a) if (!isNum(x)) throw py.err("TypeError", `must be real number, not ${typeName(x)}`);
          return new F(g(...a.map(nv)));
        };
        const log = (x, g) => {
          if (!isNum(x)) throw py.err("TypeError", `must be real number, not ${typeName(x)}`);
          if (nv(x) <= 0) throw py.err("ValueError", "math domain error");
          return g(nv(x));
        };
        const whole = (x, g) => {
          if (!isNum(x)) throw py.err("TypeError", `must be real number, not ${typeName(x)}`);
          if (!(x instanceof F)) return x;
          if (!Number.isFinite(x.v))
            throw Number.isNaN(x.v)
              ? py.err("ValueError", "cannot convert float NaN to integer")
              : py.err("OverflowError", "cannot convert float infinity to integer");
          return small(BigInt(g(x.v)));
        };
        const range1 = (a, b) => {
          let n = 1n;
          for (let i = a; i <= b; i++) n *= BigInt(i);
          return n;
        };
        return new Module("math", {
          pi: new F(Math.PI),
          e: new F(Math.E),
          inf: new F(Infinity),
          nan: new F(NaN),
          sqrt: ([x]) => {
            if (nv(x) < 0) throw py.err("ValueError", "math domain error");
            return new F(Math.sqrt(nv(x)));
          },
          tau: new F(Math.PI * 2),
          floor: ([x]) => whole(x, Math.floor),
          ceil: ([x]) => whole(x, Math.ceil),
          trunc: ([x]) => whole(x, Math.trunc),
          asin: f(Math.asin),
          acos: f(Math.acos),
          atan: f(Math.atan),
          sinh: f(Math.sinh),
          cosh: f(Math.cosh),
          tanh: f(Math.tanh),
          cbrt: f(Math.cbrt),
          fmod: f((x, y) => x % y),
          copysign: f((x, y) => Math.abs(x) * (y < 0 || Object.is(y, -0) ? -1 : 1)),
          modf: ([x]) => tuple([new F(nv(x) % 1), new F(Math.trunc(nv(x)))]),
          prod: ([l], kw) => [...py.iter(l)].reduce((a, x) => py.binary("*", a, x), kw.start ?? 1),
          fsum: ([l]) => py.builtins.sum([[...py.iter(l)].map((x) => new F(nv(x)))], {}),
          dist: ([p, q]) => new F(Math.hypot(...[...p].map((x, i) => nv(x) - nv(q[i])))),
          isqrt: ([n]) => Math.floor(Math.sqrt(nv(n))),
          comb: ([n, k]) => (k > n ? 0 : small(range1(n - k + 1, n) / range1(1, k))),
          perm: ([n, k]) => (k > n ? 0 : small(range1(n - (k ?? n) + 1, n))),
          lcm: (a) => a.reduce((x, y) => Math.abs(x * y) / (gcd(x, y) || 1), 1),
          isinf: ([x]) => Math.abs(nv(x)) === Infinity,
          isfinite: ([x]) => Number.isFinite(nv(x)),
          fabs: f(Math.abs),
          sin: f(Math.sin),
          cos: f(Math.cos),
          tan: f(Math.tan),
          atan2: f(Math.atan2),
          exp: f(Math.exp),
          pow: f(Math.pow),
          hypot: f(Math.hypot),
          radians: f((x) => (x * Math.PI) / 180),
          degrees: f((x) => (x * 180) / Math.PI),
          log: ([x, b]) => new F(b === undefined ? log(x, Math.log) : log(x, Math.log) / log(b, Math.log)),
          log2: ([x]) => new F(log(x, Math.log2)),
          log10: ([x]) => new F(log(x, Math.log10)),
          log1p: f(Math.log1p),
          gcd: (a) => a.reduce((x, y) => gcd(x, y), 0),
          factorial: ([n]) => {
            if (!isNum(n) || n instanceof F)
              throw py.err("TypeError", `'${typeName(n)}' object cannot be interpreted as an integer`);
            if (n < 0) throw py.err("ValueError", "factorial() not defined for negative values");
            return small(range1(1, n));
          },
          isclose: ([a, b], kw) =>
            Math.abs(nv(a) - nv(b)) <=
            Math.max(nv(kw.rel_tol ?? 1e-9) * Math.max(Math.abs(nv(a)), Math.abs(nv(b))), nv(kw.abs_tol ?? 0)),
          isnan: ([x]) => Number.isNaN(nv(x)),
        });
      },
      "re": () =>
        new Module(
          "re",
          Object.assign(
            {
              compile: ([p, f], kw) => compiled(p, f || kw.flags),
              escape: ([s]) => s.replace(/[.*+?^${}()|[\]\\\s#&~-]/g, "\\$&"),
              error: reError,
              Pattern: new Class("Pattern"),
              Match: new Class("Match"),
            },
            FLAGS,
            Object.fromEntries(
              [
                ["search", 2],
                ["match", 2],
                ["fullmatch", 2],
                ["findall", 2],
                ["finditer", 2],
                ["split", 3],
                ["sub", 4],
                ["subn", 4],
              ].map(([n, at_]) => [n, (a, kw) => compiled(a[0], a[at_] || kw.flags).attrs[n](a.slice(1, at_), kw)]),
            ),
          ),
        ),
      "socket": () => {
        const connect = (/** @type {any[]} */ [name, port]) => {
          const r = service(name, Number(port));
          if (r.why) throw connectError(r, name, port);
          return r;
        };
        const sock = () => {
          const self = thing("socket.socket", {
            connect: ([a]) => void connect([...a]),
            connect_ex: ([a]) => {
              const r = service(a[0], Number(a[1]));
              if (r.why === "name") throw connectError(r);
              return r.why ? (r.why === "timeout" ? 11 : 111) : 0;
            },
            settimeout: () => null,
            setsockopt: () => null,
            bind: ([a]) => void (self.at = [...a]),
            listen: () => null,
            accept: () => {
              throw new Endless({
                host: self.at[0] || "0.0.0.0",
                port: self.at[1],
                handle: () => ({ error: "curl: (52) Empty reply from server" }),
                quiet: true,
              });
            },
            send: ([b]) => b.v.length,
            sendall: () => null,
            recv: () => new Bytes(""),
            close: () => null,
            getsockname: () => tuple([host.ip, 40000]),
            __enter__: () => self,
            __exit__: () => false,
          });
          return self;
        };
        return new Module("socket", {
          gethostname: () => host.name,
          getfqdn: () => host.name,
          gethostbyname: ([n]) => {
            const ip =
              n === host.name
                ? host.ip
                : n === "localhost"
                  ? "127.0.0.1"
                  : /^[\d.]+$/.test(n)
                    ? n
                    : world.resolveName(n, sh.from());
            if (!ip) throw connectError({ why: "name" });
            return ip;
          },
          create_connection: ([a]) => (connect([...a]), sock()),
          socket: sock,
          setdefaulttimeout: () => null,
          AF_INET: 2,
          SOCK_STREAM: 1,
          SOCK_DGRAM: 2,
          SOL_SOCKET: 1,
          SO_REUSEADDR: 2,
          gaierror: errors.gaierror,
          timeout: ERRORS.TimeoutError,
          error: ERRORS.OSError,
        });
      },
      "platform": () =>
        new Module("platform", {
          python_version: () => o.version,
          system: () => "Linux",
          machine: () => "x86_64",
          node: () => host.name,
          release: () => uname().release,
          platform: () => `Linux-${uname().release}-x86_64-with-glibc2.36`,
        }),
      "collections": () => {
        const counter = ([l], kw) => {
          const d = Object.assign(new D(py), { kind: "Counter" });
          if (l instanceof D) for (const [k, v] of l.list) d.set(k, v);
          else if (l !== undefined && l !== null) for (const x of py.iter(l)) d.set(x, (d.get(x) || 0) + 1);
          for (const [k, v] of Object.entries(kw)) d.set(k, v);
          return d;
        };
        const kind = (name, make) =>
          Object.assign(make, {
            shown: `collections.${name}`,
            pyName: name,
            test: (v) => v instanceof D && v.kind === name,
          });
        return new Module("collections", {
          Counter: kind("Counter", counter),
          defaultdict: kind("defaultdict", ([f = null, from]) =>
            Object.assign(new D(py, from ? from.list : []), { kind: "defaultdict", missing: f }),
          ),
          OrderedDict: kind("OrderedDict", ([l], kw) =>
            Object.assign(
              new D(py, (l === undefined ? [] : l instanceof D ? l.list : [...py.iter(l)]).concat(Object.entries(kw))),
              { kind: "OrderedDict" },
            ),
          ),
          namedtuple: ([name, f], kw) => {
            const fields = typeof f === "string" ? f.trim().split(/[\s,]+/) : [...f];
            const or = kw.defaults ? [...py.iter(kw.defaults)] : [];
            return tupleClass(
              new Class(name),
              fields,
              Object.fromEntries(or.map((v, i) => [fields[fields.length - or.length + i], v])),
            );
          },
          deque: Object.assign(
            ([l, n], kw) => {
              const all = l === undefined ? [] : [...py.iter(l)];
              const max = n ?? kw.maxlen ?? Infinity;
              const trim = (left) => {
                while (all.length > max) left ? all.pop() : all.shift();
                return null;
              };
              trim();
              const some = (f) => () => {
                if (!all.length) throw py.err("IndexError", "pop from an empty deque");
                return f();
              };
              return thing(
                "collections.deque",
                {
                  append: ([x]) => (all.push(x), trim()),
                  appendleft: ([x]) => (all.unshift(x), trim(true)),
                  pop: some(() => all.pop()),
                  popleft: some(() => all.shift()),
                  extend: ([x]) => (all.push(...py.iter(x)), trim()),
                  extendleft: ([x]) => {
                    for (const y of py.iter(x)) all.unshift(y);
                    return trim(true);
                  },
                  rotate: ([k = 1]) => {
                    const by = all.length ? ((k % all.length) + all.length) % all.length : 0;
                    all.unshift(...all.splice(all.length - by));
                  },
                  remove: ([x]) => void all.splice(py.call(py.attr(all, "index"), [x]), 1),
                  index: ([x]) => py.call(py.attr(all, "index"), [x]),
                  count: ([x]) => all.filter((y) => py.equal(x, y)).length,
                  reverse: () => void all.reverse(),
                  clear: () => void all.splice(0),
                  maxlen: max < Infinity ? max : null,
                },
                {
                  lines: () => all,
                  size: () => all.length,
                  getItem: (i) => py.item(all, i),
                  setItem: (i, v) => py.setItem(all, i, v),
                  equals: (x) => x && x.typeName === "collections.deque" && py.equal(all, [...x.lines()]),
                  repr: () => `deque(${py.repr(all)}${max < Infinity ? `, maxlen=${max}` : ""})`,
                },
              );
            },
            { shown: "collections.deque", pyName: "deque", test: (v) => !!v && v.typeName === "collections.deque" },
          ),
        });
      },
      "itertools": () => {
        const it = (name, f) => lazy("itertools." + name, f);
        const chain = (lists) =>
          it("chain", function* () {
            for (const l of lists) yield* py.iter(l);
          });
        const choose = (all, k, from, step) =>
          k
            ? all.slice(from).flatMap((x, i) => choose(all, k - 1, from + i + step, step).map((y) => [x].concat(y)))
            : [[]];
        const slice = (l, a, b, c = 1) =>
          it("islice", function* () {
            if (b !== null && b <= a) return;
            let i = 0;
            for (const x of py.iter(l)) {
              if (i >= a && (i - a) % c === 0) yield x;
              if (++i === b) return;
            }
          });
        return new Module("itertools", {
          chain: Object.assign((l) => chain(l), {
            pyName: "chain",
            shown: "itertools.chain",
            attrs: { from_iterable: ([l]) => chain(py.iter(l)) },
          }),
          count: ([a = 0, s = 1], kw) =>
            it("count", function* () {
              for (let i = kw.start ?? a; ; i = py.binary("+", i, kw.step ?? s)) yield i;
            }),
          cycle: ([l]) => {
            const all = [...py.iter(l)];
            return it("cycle", function* () {
              while (all.length) yield* all;
            });
          },
          repeat: ([x, n = Infinity], kw) =>
            it("repeat", function* () {
              for (let i = 0; i < (kw.times ?? n); i++) yield x;
            }),
          islice: ([l, a, b, c]) => (b === undefined ? slice(l, 0, a) : slice(l, a ?? 0, b, c ?? 1)),
          takewhile: ([f, l]) =>
            it("takewhile", function* () {
              for (const x of py.iter(l)) {
                if (!py.truth(py.call(f, [x]))) return;
                yield x;
              }
            }),
          dropwhile: ([f, l]) =>
            it("dropwhile", function* () {
              let on = false;
              for (const x of py.iter(l)) if (on || (on = !py.truth(py.call(f, [x])))) yield x;
            }),
          filterfalse: ([f, l]) =>
            it("filterfalse", function* () {
              for (const x of py.iter(l)) if (!py.truth(f === null ? x : py.call(f, [x]))) yield x;
            }),
          compress: ([l, s]) =>
            it("compress", function* () {
              for (const [x, y] of py.builtins.zip([l, s], {})) if (py.truth(y)) yield x;
            }),
          starmap: ([f, l]) =>
            it("starmap", function* () {
              for (const x of py.iter(l)) yield py.call(f, [...py.iter(x)]);
            }),
          zip_longest: (l, kw) => {
            const all = l.map((x) => [...py.iter(x)]);
            return it("zip_longest", function* () {
              for (let i = 0; i < Math.max(...all.map((x) => x.length)); i++)
                yield tuple(all.map((x) => (i < x.length ? x[i] : (kw.fillvalue ?? null))));
            });
          },
          pairwise: ([l]) => {
            const all = [...py.iter(l)];
            return it("pairwise", () =>
              all
                .slice(1)
                .map((x, i) => tuple([all[i], x]))
                .values());
          },
          ...(py.old(12)
            ? {}
            : {
                batched: ([l, n]) => {
                  const all = [...py.iter(l)];
                  return it("batched", function* () {
                    for (let i = 0; i < all.length; i += n) yield tuple(all.slice(i, i + n));
                  });
                },
              }),
          tee: ([l, n = 2]) => {
            const all = [...py.iter(l)];
            return tuple([...Array(n).keys()].map(() => it("_tee", () => all[Symbol.iterator]())));
          },
          product: (l, kw) => {
            const lists = l.map((x) => [...py.iter(x)]);
            const all = [...Array(kw.repeat || 1).keys()].flatMap(() => lists);
            return it("product", function* () {
              yield* all.reduce((a, x) => a.flatMap((y) => x.map((z) => y.concat([z]))), [[]]).map((x) => tuple(x));
            });
          },
          combinations: ([l, n]) =>
            it("combinations", function* () {
              for (const x of choose([...py.iter(l)], n, 0, 1)) yield tuple(x);
            }),
          combinations_with_replacement: ([l, n]) =>
            it("combinations_with_replacement", function* () {
              for (const x of choose([...py.iter(l)], n, 0, 0)) yield tuple(x);
            }),
          permutations: ([l, n]) => {
            const all = [...py.iter(l)];
            const go = (left, k) =>
              k
                ? left.flatMap((x, i) =>
                    go(left.slice(0, i).concat(left.slice(i + 1)), k - 1).map((y) => [x].concat(y)),
                  )
                : [[]];
            return it("permutations", function* () {
              for (const x of go(all, n ?? all.length)) yield tuple(x);
            });
          },
          accumulate: ([l, f], kw) =>
            it("accumulate", function* () {
              let t = kw.initial ?? null;
              if (t !== null) yield t;
              for (const x of py.iter(l)) {
                t = t === null ? x : f || kw.func ? py.call(f || kw.func, [t, x]) : py.binary("+", t, x);
                yield t;
              }
            }),
          groupby: ([l, key], kw) => {
            const f = key || kw.key;
            const out = [];
            for (const x of py.iter(l)) {
              const k = f ? py.call(f, [x]) : x;
              const last = out[out.length - 1];
              if (last && py.equal(last[0], k)) last[1].push(x);
              else out.push([k, [x]]);
            }
            return it("groupby", function* () {
              for (const [k, x] of out) yield tuple([k, it("_grouper", () => x[Symbol.iterator]())]);
            });
          },
        });
      },
      "functools": () => {
        const cache = (f, max = null) => {
          let seen = new D(py);
          let hits = 0;
          const g = Object.assign(
            (a, kw) => {
              const k = tuple(a.concat(Object.entries(kw).map((x) => tuple(x))));
              if (seen.has(k)) {
                hits++;
                return seen.get(k);
              }
              const v = py.call(f, a, kw);
              if (max !== null && seen.m.size >= max) seen.delete(seen.list[0][0]);
              seen.set(k, v);
              misses++;
              return v;
            },
            {
              pyName: f.name,
              method: true,
              attrs: {
                __wrapped__: f,
                __doc__: py.findAttr(f, "__doc__") ?? null,
                cache_clear: () => {
                  seen = new D(py);
                  hits = misses = 0;
                },
                cache_info: () =>
                  named("CacheInfo", ["hits", "misses", "maxsize", "currsize"], [hits, misses, max, seen.m.size]),
              },
            },
          );
          let misses = 0;
          return g;
        };
        const isFn = (f) => f instanceof Fn || typeof f === "function";
        return new Module("functools", {
          wraps:
            ([f]) =>
            ([g]) => {
              if (g instanceof Fn && f instanceof Fn) {
                Object.assign(g, { name: f.name, qual: f.qual });
                Object.assign(g.attrs, f.attrs, { __wrapped__: f, __doc__: py.findAttr(f, "__doc__") });
              } else if (g instanceof Fn) g.name = f.pyName || g.name;
              return g;
            },
          lru_cache: ([f], kw) =>
            isFn(f) ? cache(f, 128) : ([g]) => cache(g, "maxsize" in kw ? kw.maxsize : f === undefined ? 128 : f),
          cache: ([f]) => cache(f),
          cached_property: ([f]) => ({ cached: f, typeName: "functools.cached_property" }),
          partial: ([f, ...a], kw) =>
            Object.assign((b, kw2) => py.call(f, a.concat(b), Object.assign({}, kw, kw2)), {
              pyName: "partial",
              attrs: { func: f, args: tuple(a), keywords: new D(py, Object.entries(kw)) },
            }),
          reduce: ([f, l, from]) => {
            const all = [...py.iter(l)];
            if (!all.length && from === undefined)
              throw py.err("TypeError", "reduce() of empty iterable with no initial value");
            return all.reduce((a, b) => py.call(f, [a, b]), from === undefined ? all.shift() : from);
          },
          total_ordering: ([c]) => {
            const has = (n) => c.find(n);
            const is = (n, a) => py.truth(py.call(has(n), a));
            const less = has("__lt__") ? (a, b) => is("__lt__", [a, b]) : (a, b) => is("__gt__", [b, a]);
            Object.assign(
              c.attrs,
              has("__lt__") ? {} : { __lt__: method(([a, b]) => less(a, b)) },
              has("__gt__") ? {} : { __gt__: method(([a, b]) => less(b, a)) },
              has("__le__") ? {} : { __le__: method(([a, b]) => less(a, b) || py.equal(a, b)) },
              has("__ge__") ? {} : { __ge__: method(([a, b]) => less(b, a) || py.equal(a, b)) },
            );
            return c;
          },
        });
      },
      "operator": () => {
        const two = Object.entries({
          add: "+",
          sub: "-",
          mul: "*",
          truediv: "/",
          floordiv: "//",
          mod: "%",
          pow: "**",
          and_: "&",
          or_: "|",
          xor: "^",
        }).map(([n, op]) => [n, ([x, y]) => py.binary(op, x, y)]);
        const cmp = Object.entries({ eq: "==", ne: "!=", lt: "<", le: "<=", gt: ">", ge: ">=", is_: "is" }).map(
          ([n, op]) => [n, ([x, y]) => py.compare(op, x, y)],
        );
        const dotted = (v, k) => k.split(".").reduce((x, n) => py.attr(x, n), v);
        return new Module(
          "operator",
          Object.assign(Object.fromEntries(two.concat(cmp)), {
            itemgetter:
              (keys) =>
              ([v]) =>
                keys.length === 1 ? py.item(v, keys[0]) : tuple(keys.map((k) => py.item(v, k))),
            attrgetter:
              (keys) =>
              ([v]) =>
                keys.length === 1 ? dotted(v, keys[0]) : tuple(keys.map((k) => dotted(v, k))),
            methodcaller:
              ([n, ...more], kw) =>
              ([v]) =>
                py.call(py.attr(v, n), more, kw),
            not_: ([v]) => !py.truth(v),
            neg: ([v]) => py.binary("*", v, -1),
            contains: ([x, y]) => py.compare("in", y, x),
            getitem: ([x, y]) => py.item(x, y),
          }),
        );
      },
      "logging": () => IG.pyTools.logging(py, kit),
      "logging.handlers": () => py.load("logging").attrs.handlers,
      "logging.config": () => py.load("logging").attrs.config,
      "argparse": () => IG.pyTools.argparse(py, kit),
      "subprocess": processes,
      "pathlib": () =>
        new Module("pathlib", {
          Path: Object.assign(new Class("Path"), {
            make: (a) => path(a.length ? join(a.map((x) => x.path ?? x)) : "."),
            attrs: { cwd: () => path(sh.cwd), home: () => path(sh.home()) },
            test: (v) => !!v && v.path !== undefined,
          }),
        }),
      "glob": () => new Module("glob", { glob: ([p]) => globbed(p, sh.cwd), iglob: ([p]) => globbed(p, sh.cwd) }),
      "shutil": () =>
        new Module("shutil", {
          copy: ([a, b]) => {
            const t = open([a], {}).attrs.read([]);
            const to = vfs.isDir(at(b)) ? join([py.str(b), base(py.str(a))]) : b;
            open([to, "w"], {}).attrs.write([t]);
            return to;
          },
          rmtree: ([p], kw) => {
            if (!vfs.isDir(at(p))) {
              if (kw.ignore_errors) return null;
              throw nofile(p);
            }
            if (!sh.canDelete(at(p))) throw denied(p);
            vfs.remove(at(p), true);
          },
          move: ([a, b]) => osModule().attrs.rename([a, vfs.isDir(at(b)) ? join([b, base(a)]) : b]),
          which: ([n]) => {
            const f = sh.which(n);
            return f ? f.path : null;
          },
          disk_usage: () => {
            const total = (host.diskGiB || 30) * 1024 ** 3;
            const used = Math.round((host.baseUsedGiB || 9) * 1024 ** 3);
            return named("usage", ["total", "used", "free"], [total, used, total - used]);
          },
        }),
      "signal": () =>
        new Module("signal", {
          SIGTERM: 15,
          SIGINT: 2,
          SIGHUP: 1,
          SIGKILL: 9,
          SIGUSR1: 10,
          signal([s, f]) {
            const was = py.signals[nv(s)];
            py.signals[nv(s)] = f;
            return was === undefined ? 0 : was;
          },
          getsignal: ([s]) => py.signals[nv(s)] || 0,
          Signals: ([s]) => {
            const [name] =
              Object.entries({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGUSR1: 10, SIGTERM: 15 }).find(
                (x) => x[1] === nv(s),
              ) || [];
            if (!name) throw py.err("ValueError", `${nv(s)} is not a valid Signals`);
            return thing("Signals", { name, value: nv(s) }, { text: () => String(nv(s)) });
          },
          strsignal: ([s]) => ({ 1: "Hangup", 2: "Interrupt", 9: "Killed", 15: "Terminated" })[nv(s)] || null,
          pause: () => {
            throw new Endless();
          },
          SIG_IGN: 1,
          SIG_DFL: 0,
        }),
      "threading": () => {
        const lock = () =>
          thing("_thread.lock", {
            acquire: () => true,
            release: () => null,
            locked: () => false,
            __enter__: () => true,
            __exit__: () => false,
          });
        return new Module("threading", {
          Thread: Object.assign(new Class("Thread"), {
            module: "threading",
            attrs: {
              __init__: method(([self, , target], kw) => {
                py.threads = (py.threads || 0) + 1;
                const f = kw.target || target;
                Object.assign(self.attrs, {
                  _target: f || null,
                  _args: kw.args ? [...kw.args] : [],
                  _kwargs: kw.kwargs || null,
                  name: kw.name || `Thread-${py.threads}${f && f.name && !py.old(10) ? ` (${f.name})` : ""}`,
                  daemon: !!kw.daemon,
                });
              }),
              run: method(([self]) => {
                const { _target: f, _args: a, _kwargs: k } = self.attrs;
                if (f) py.call(f, a, k ? Object.fromEntries(k.list) : {});
              }),
              // it runs to its end at once: nothing else happens at the same time here
              start: method(([self]) => {
                const depth = py.frames.length;
                const before = py.thread;
                py.thread = self;
                try {
                  py.call(py.attr(self, "run"), []);
                } catch (e) {
                  if (e instanceof PyErr) {
                    e.from = depth;
                    o.err(`Exception in thread ${self.attrs.name}:\n${py.traceback(e)}`);
                    py.frames.length = depth;
                  } else if (!(e instanceof Endless) || e.server) throw e;
                } finally {
                  py.thread = before;
                }
              }),
              join: method(() => null),
              is_alive: method(() => false),
            },
          }),
          Lock: () => lock(),
          RLock: () => lock(),
          Semaphore: () => lock(),
          active_count: () => 1,
          main_thread: () => thing("threading._MainThread", { name: "MainThread" }),
          get_ident: () => 140000000000000,
          Event: () => {
            let set = false;
            return thing("threading.Event", {
              set: () => void (set = true),
              is_set: () => set,
              wait: ([s]) =>
                s === undefined && !set
                  ? (() => {
                      throw new Endless();
                    })()
                  : (s && sleep(s), set),
              clear: () => void (set = false),
            });
          },
          current_thread: () => py.thread || thing("threading._MainThread", { name: "MainThread" }),
        });
      },
      "string": () =>
        new Module("string", {
          ascii_lowercase: "abcdefghijklmnopqrstuvwxyz",
          ascii_uppercase: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
          ascii_letters: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
          digits: "0123456789",
          punctuation: "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~",
          hexdigits: "0123456789abcdefABCDEF",
          whitespace: " \t\n\r\x0b\x0c",
          printable:
            "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~ \t\n\r\x0b\x0c",
          capwords: ([s]) =>
            s
              .split(/\s+/)
              .map((w) => w.slice(0, 1).toUpperCase() + w.slice(1).toLowerCase())
              .join(" "),
          Template: ([t]) => {
            const fill =
              (soft) =>
              ([d], kw) =>
                t.replace(/\$(?:\$|(\w+)|\{(\w+)\})/g, (m, x, y) => {
                  const k = x || y;
                  if (!k) return "$";
                  const v = k in kw ? kw[k] : d instanceof D ? d.get(k) : undefined;
                  if (v === undefined && !soft) throw py.err("KeyError", k);
                  return v === undefined ? m : py.str(v);
                });
            return thing("string.Template", { template: t, substitute: fill(false), safe_substitute: fill(true) });
          },
        }),
      "uuid": () => {
        const make = () => {
          const h = [...Array(32).keys()]
            .map((i) => (i === 12 ? "4" : i === 16 ? "89ab"[between(0, 3)] : "0123456789abcdef"[between(0, 15)]))
            .join("");
          const t = h.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
          return thing("uuid.UUID", { hex: h }, { text: () => t, repr: () => `UUID('${t}')` });
        };
        return new Module("uuid", { uuid4: make, uuid1: make });
      },
      "secrets": () =>
        new Module("secrets", {
          token_hex: ([n = 32]) => [...Array(n * 2).keys()].map(() => "0123456789abcdef"[between(0, 15)]).join(""),
          choice: ([l]) => [...l][between(0, l.length - 1)],
          token_urlsafe: ([n = 32]) =>
            [...Array(Math.ceil((n * 4) / 3)).keys()]
              .map(() => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[between(0, 63)])
              .join(""),
        }),
      "hashlib": () => {
        const one =
          (name) =>
          ([b]) => {
            const check = (x) => {
              if (typeof x === "string") throw py.err("TypeError", "Strings must be encoded before hashing");
              return textOf(x);
            };
            let text = b === undefined ? "" : check(b);
            return thing(
              "_hashlib.HASH",
              {
                hexdigest: () => IG.hash[name](text),
                digest: () =>
                  new Bytes(IG.hash[name](text).replace(/../g, (h) => String.fromCharCode(parseInt(h, 16)))),
                update: ([x]) => void (text += check(x)),
                name,
              },
              { repr: () => `<${name} _hashlib.HASH object @ ${py.address({})}>` },
            );
          };
        const all = Object.keys(IG.hash).filter((n) => /^(md5|sha\d+)$/.test(n));
        return new Module(
          "hashlib",
          Object.assign(Object.fromEntries(all.map((n) => [n, one(n)])), {
            new: ([n, b]) => one(n)([b]),
            algorithms_available: new S(py, all),
          }),
        );
      },
      "base64": () => {
        const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        const raw = (b) => {
          if (!(b instanceof Bytes)) throw py.err("TypeError", `a bytes-like object is required, not '${typeName(b)}'`);
          return b.v;
        };
        const decoded = (t) => {
          const plain = t.replace(/\s/g, "");
          if (plain.length % 4) throw py.err(errorClass("Error", ERRORS.ValueError, "binascii"), "Incorrect padding");
          let bits = "";
          for (const c of plain.replace(/=+$/, "")) bits += Math.max(0, B64.indexOf(c)).toString(2).padStart(6, "0");
          return new Bytes((bits.match(/.{8}/g) || []).map((b) => String.fromCharCode(parseInt(b, 2))).join(""));
        };
        const encoded = (t) => {
          const bits = [...t].map((c) => c.charCodeAt(0).toString(2).padStart(8, "0")).join("");
          const out = (bits.match(/.{1,6}/g) || []).map((b) => B64[parseInt(b.padEnd(6, "0"), 2)]).join("");
          return out + "=".repeat((4 - (out.length % 4)) % 4);
        };
        return new Module("base64", {
          b64encode: ([b]) => new Bytes(encoded(raw(b))),
          b64decode: ([b]) => decoded(textOf(b)),
          urlsafe_b64encode: ([b]) => new Bytes(encoded(raw(b)).replace(/\+/g, "-").replace(/\//g, "_")),
          urlsafe_b64decode: ([b]) => decoded(textOf(b).replace(/-/g, "+").replace(/_/g, "/")),
        });
      },
      "atexit": () => new Module("atexit", { register: ([f]) => (py.exits.push(f), f) }),
      "typing": () => {
        const text = (x) =>
          x === null
            ? "None"
            : Array.isArray(x)
              ? `[${x.map(text).join(", ")}]`
              : (x && x.shown) || (x instanceof Class ? `__main__.${x.name}` : py.repr(x));
        const hint = (n) =>
          thing(
            "typing._SpecialForm",
            {},
            {
              repr: () => `typing.${n}`,
              getItem: (i) => {
                const list = i instanceof T ? [...i] : [i];
                return thing("typing._GenericAlias", {}, { repr: () => `typing.${n}[${list.map(text).join(", ")}]` });
              },
            },
          );
        return new Module(
          "typing",
          Object.fromEntries(
            "Any Optional Union List Dict Tuple Set FrozenSet Callable Iterable Iterator Annotated Literal Generator Sequence Mapping MutableMapping Type ClassVar Final Awaitable Coroutine AsyncGenerator AsyncIterator Deque DefaultDict Counter NoReturn Never Self TypeAlias Concatenate"
              .split(" ")
              .map((n) => [n, hint(n)])
              .concat([
                [
                  "NamedTuple",
                  Object.assign(new Class("NamedTuple"), {
                    build: (cls) =>
                      tupleClass(
                        cls,
                        cls.fields.map((x) => x[0]),
                        Object.fromEntries(cls.fields.filter((x) => x[0] in cls.attrs).map(([n]) => [n, cls.attrs[n]])),
                      ),
                  }),
                ],
                [
                  "TypedDict",
                  Object.assign(new Class("TypedDict"), {
                    build: (cls) => Object.assign(cls, { make: (a, kw) => py.builtins.dict(a, kw) }),
                  }),
                ],
                ["Protocol", new Class("Protocol")],
                ["Generic", new Class("Generic", [], { __class_getitem__: ([c]) => c })],
                ["TypeVar", ([n]) => thing("typing.TypeVar", { __name__: n }, { repr: () => `~${n}` })],
                ["cast", ([, v]) => v],
                ["overload", ([f]) => f],
                ["runtime_checkable", ([c]) => c],
                ["get_type_hints", ([v]) => py.attr(v, "__annotations__")],
                ["TYPE_CHECKING", false],
              ]),
          ),
        );
      },
      "abc": () =>
        new Module("abc", {
          ABC: Object.assign(new Class("ABC"), { module: "abc" }),
          ABCMeta: new Class("ABCMeta"),
          abstractmethod: ([f]) => {
            const g = f && (f.property || f.staticFn || f.classFn || f);
            if (g) g.isAbstract = true;
            return f;
          },
        }),
      "__future__": () => new Module("__future__", { annotations: true, print_function: true, division: true }),
      "warnings": () =>
        new Module("warnings", {
          filterwarnings: () => null,
          simplefilter: () => null,
          warn: ([t]) => void o.err(`${o.file}:${py.frames[py.frames.length - 1].line}: UserWarning: ${py.str(t)}\n`),
        }),
      "traceback": () =>
        new Module("traceback", {
          print_exc: () => void (py.handling && o.err(py.traceback(py.handling))),
          format_exc: () => (py.handling ? py.traceback(py.handling) : "NoneType: None\n"),
        }),
      "textwrap": () => {
        const wrapped = (t, w, kw) => {
          const rows = [];
          let row = kw.initial_indent ?? "";
          let empty = true;
          for (const word of t.trim().split(/\s+/).filter(Boolean)) {
            if (!empty && row.length + 1 + word.length > w) {
              rows.push(row);
              row = kw.subsequent_indent ?? "";
              empty = true;
            }
            row += (empty ? "" : " ") + word;
            empty = false;
          }
          return empty ? rows : rows.concat(row);
        };
        return new Module("textwrap", {
          indent: ([t, pre]) => t.replace(/^(?=.*\S)/gm, pre),
          wrap: ([t, w = 70], kw) => wrapped(t, kw.width ?? w, kw),
          fill: ([t, w = 70], kw) => wrapped(t, kw.width ?? w, kw).join("\n"),
          shorten: ([t, w], kw) => {
            const plain = t.trim().replace(/\s+/g, " ");
            const end = kw.placeholder ?? " [...]";
            const max = kw.width ?? w;
            if (plain.length <= max) return plain;
            const cut = wrapped(plain, max - end.length, {})[0] || "";
            return cut ? cut + end : end.trim();
          },
          dedent: ([t]) => {
            const pad = Math.min(
              ...t
                .split("\n")
                .filter((l) => l.trim())
                .map((l) => /^\s*/.exec(l)[0].length),
            );
            return t
              .split("\n")
              .map((l) => l.slice(pad))
              .join("\n");
          },
        });
      },
      "copy": () => {
        const copied = (v, f, seen) => {
          if (
            v === null ||
            typeof v !== "object" ||
            v instanceof F ||
            v instanceof Bytes ||
            v instanceof Class ||
            v instanceof Fn
          )
            return v;
          if (seen.has(v)) return seen.get(v);
          const keep = (x) => (seen.set(v, x), x);
          if (v instanceof T)
            return Object.assign(
              tuple([...v].map(f)),
              v.names ? { typeName: v.typeName, names: v.names, nt: v.nt, more: v.more } : {},
            );
          if (Array.isArray(v)) {
            const l = keep([]);
            for (const x of v) l.push(f(x));
            return l;
          }
          if (v instanceof D) {
            const d = keep(Object.assign(new D(py), { kind: v.kind, missing: v.missing }));
            for (const [k, x] of v.list) d.set(k, f(x));
            return d;
          }
          if (v instanceof S) return Object.assign(new S(py, v.list), { frozen: v.frozen });
          if (v instanceof Obj && !v.cls.members) {
            const n = keep(new Obj(v.cls));
            if (v.plain !== undefined) n.plain = f(v.plain);
            for (const [k, x] of Object.entries(v.attrs)) n.attrs[k] = f(x);
            return n;
          }
          return v;
        };
        const hook = (v, name, or) => {
          const f = v instanceof Obj && v.cls.find(name);
          return f ? py.call(f, name === "__copy__" ? [v] : [v, new D(py)]) : or();
        };
        return new Module("copy", {
          deepcopy: ([v]) =>
            hook(v, "__deepcopy__", () => {
              const seen = new Map();
              const deep = (x) => copied(x, deep, seen);
              return deep(v);
            }),
          copy: ([v]) => hook(v, "__copy__", () => (v instanceof T ? v : copied(v, (x) => x, new Map()))),
        });
      },
      "dataclasses": () => {
        const FIELD = "dataclasses.Field";
        const frozenError = errorClass("FrozenInstanceError", ERRORS.AttributeError, "dataclasses");
        const make = ([cls], kw) => {
          const all = new Map();
          for (const c of cls.mro.slice().reverse())
            for (const [name, type] of c.fields || []) {
              if (/ClassVar/.test(JSON.stringify(type, (k, v) => (typeof v === "bigint" ? String(v) : v)) || ""))
                continue;
              const v = name in c.attrs ? c.attrs[name] : all.has(name) && !(name in c.attrs) ? undefined : undefined;
              const f = v && v.typeName === FIELD ? v : { typeName: FIELD, or: v };
              if ((Array.isArray(f.or) && !(f.or instanceof T)) || f.or instanceof D || f.or instanceof S)
                throw py.err(
                  "ValueError",
                  `mutable default ${py.repr(py.builtins.type([f.or]))} for field ${name} is not allowed: use default_factory`,
                );
              all.set(name, Object.assign({ name, init: true, repr: true, compare: true }, f));
              if (v && v.typeName === FIELD) {
                if (f.or === undefined) delete c.attrs[name];
                else c.attrs[name] = f.or;
              }
            }
          const fields = [...all.values()];
          const params = fields.filter((f) => f.init);
          const seen = params.findIndex((f) => f.or !== undefined || f.factory);
          const late =
            seen < 0
              ? null
              : params.slice(seen).find((f) => f.or === undefined && !f.factory && !f.only && !kw.kw_only);
          if (late)
            throw py.err(
              "TypeError",
              `non-default argument '${late.name}' follows default argument${py.old(12) ? "" : ` '${params[seen].name}'`}`,
            );
          const init = new Fn({
            name: "__init__",
            qual: `${cls.name}.__init__`,
            params: [{ name: "self" }].concat(
              params.map((f) =>
                Object.assign(
                  { name: f.name, only: !!(f.only || kw.kw_only) },
                  f.or !== undefined || f.factory ? { value: f.or ?? f } : {},
                ),
              ),
            ),
            body: [],
          });
          if (kw.init !== false)
            cls.attrs.__init__ = method((a, k) => {
              py.call(init, a, k); // the errors of a wrong call
              const [self, ...given] = a;
              for (const f of fields) {
                const i = f.only || kw.kw_only ? -1 : params.indexOf(f);
                self.attrs[f.name] =
                  f.init && i >= 0 && i < given.length
                    ? given[i]
                    : f.init && f.name in k
                      ? k[f.name]
                      : f.factory
                        ? py.call(f.factory, [])
                        : f.or;
              }
              const post = cls.find("__post_init__");
              if (post) py.call(post, [self]);
            });
          const values = (x, how) => tuple(fields.filter((f) => f[how]).map((f) => x.attrs[f.name]));
          if (kw.repr !== false && !("__repr__" in cls.attrs))
            cls.attrs.__repr__ = method(
              ([x]) =>
                `${x.cls.qual || x.cls.name}(${fields
                  .filter((f) => f.repr)
                  .map((f) => `${f.name}=${py.repr(x.attrs[f.name])}`)
                  .join(", ")})`,
            );
          if (kw.eq !== false && !("__eq__" in cls.attrs)) {
            cls.attrs.__eq__ = method(([x, y]) =>
              y instanceof Obj && y.cls === x.cls ? py.equal(values(x, "compare"), values(y, "compare")) : P.NOTHING,
            );
            if (kw.frozen || kw.unsafe_hash)
              cls.attrs.__hash__ = method(([x]) => py.builtins.hash([values(x, "compare")]));
          }
          if (kw.order)
            for (const [n, op] of [
              ["__lt__", "<"],
              ["__le__", "<="],
              ["__gt__", ">"],
              ["__ge__", ">="],
            ])
              cls.attrs[n] = method(([x, y]) =>
                y instanceof Obj && y.cls === x.cls
                  ? py.compare(op, values(x, "compare"), values(y, "compare"))
                  : P.NOTHING,
              );
          if (kw.frozen) {
            cls.attrs.__setattr__ = method(([, n]) => {
              throw py.err(frozenError, `cannot assign to field ${py.repr(n)}`);
            });
          }
          cls.attrs.__match_args__ = tuple(params.map((f) => f.name));
          cls.dataFields = fields;
          return cls;
        };
        const plain = (x, how) =>
          x instanceof Obj && x.cls.dataFields
            ? how(x.cls.dataFields.map((f) => [f.name, plain(x.attrs[f.name], how)]))
            : x instanceof T
              ? tuple([...x].map((y) => plain(y, how)))
              : Array.isArray(x)
                ? x.map((y) => plain(y, how))
                : x instanceof D
                  ? new D(
                      py,
                      x.list.map(([k, y]) => [k, plain(y, how)]),
                    )
                  : x;
        return new Module("dataclasses", {
          dataclass: (a, kw) => (a.length ? make(a, {}) : ([c]) => make([c], kw)),
          field: (a, kw) => ({
            typeName: FIELD,
            or: kw.default,
            factory: kw.default_factory,
            init: kw.init !== false,
            repr: kw.repr !== false,
            compare: kw.compare !== false,
            only: !!kw.kw_only,
          }),
          fields: ([x]) =>
            tuple(
              ((x instanceof Class ? x : x.cls).dataFields || []).map((f) =>
                thing(FIELD, { name: f.name, default: f.or ?? null }),
              ),
            ),
          asdict: ([x]) => plain(x, (l) => new D(py, l)),
          astuple: ([x]) => plain(x, (l) => tuple(l.map((e) => e[1]))),
          replace: ([x], kw) =>
            py.call(
              x.cls,
              [],
              Object.assign(
                Object.fromEntries(x.cls.dataFields.filter((f) => f.init).map((f) => [f.name, x.attrs[f.name]])),
                kw,
              ),
            ),
          is_dataclass: ([x]) => !!(x instanceof Class ? x : x && x.cls && x.cls).dataFields,
          FrozenInstanceError: frozenError,
        });
      },
      "enum": () => {
        const base = (name, more) => Object.assign(new Class(name), { members: [], module: "enum" }, more);
        const Enum = base("Enum");
        return new Module("enum", {
          Enum,
          IntEnum: Object.assign(new Class("IntEnum", [Enum]), { members: [], module: "enum", plain: py.builtins.int }),
          StrEnum: Object.assign(new Class("StrEnum", [Enum]), { members: [], module: "enum", plain: py.builtins.str }),
          auto: () => ({ auto: true }),
          unique: ([c]) => c,
        });
      },
      "io": () => {
        const file = (name, t, binary) => {
          let text = t;
          let at1 = 0;
          const wrap = (s) => (binary ? new Bytes(s) : s);
          const self = thing(
            name,
            {
              write: ([s]) => {
                const v = binary ? s.v : s;
                text = text.slice(0, at1) + v + text.slice(at1 + v.length);
                at1 += v.length;
                return v.length;
              },
              getvalue: () => wrap(text),
              read: ([n = -1]) => {
                const got = n < 0 ? text.slice(at1) : text.slice(at1, at1 + n);
                at1 += got.length;
                return wrap(got);
              },
              readline: () => {
                const got = /^[^\n]*\n?/.exec(text.slice(at1))[0];
                at1 += got.length;
                return wrap(got);
              },
              readlines: () => [...self.lines()],
              seek: ([n]) => (at1 = n),
              tell: () => at1,
              truncate: ([n]) => ((text = text.slice(0, n ?? at1)), text.length),
              flush: () => null,
              close: () => null,
              __enter__: () => self,
              __exit__: () => false,
            },
            {
              lines: () => {
                const rows = text.slice(at1).match(/[^\n]*\n|[^\n]+$/g) || [];
                at1 = text.length;
                return rows.map(wrap);
              },
            },
          );
          return self;
        };
        return new Module("io", {
          StringIO: ([t = ""]) => file("_io.StringIO", t, false),
          BytesIO: ([b]) => file("_io.BytesIO", b ? b.v : "", true),
          open: (args, kw) => open(args, kw),
        });
      },
      "csv": () => {
        const parse1 = function* (f, kw) {
          const sep = kw.delimiter || ",";
          let row = [];
          let cell1 = "";
          let quoted = false;
          let was = false;
          for (const line of py.iter(f)) {
            const l = quoted ? line : line.replace(/\r?\n$/, "");
            if (!l && !quoted) {
              yield [];
              continue;
            }
            for (let i = 0; i < l.length; i++) {
              const c = l[i];
              if (quoted) {
                if (c === '"' && l[i + 1] === '"') {
                  cell1 += c;
                  i++;
                } else if (c === '"') quoted = false;
                else cell1 += c;
              } else if (c === '"' && !cell1) quoted = was = true;
              else if (c === sep) {
                row.push(cell1);
                cell1 = "";
                was = false;
              } else if (c !== "\n" && c !== "\r") cell1 += c;
            }
            if (quoted) continue;
            row.push(cell1);
            yield row;
            row = [];
            cell1 = "";
          }
          if (was && quoted) yield row.concat(cell1);
        };
        const writer = (f, kw) => {
          const sep = kw.delimiter || ",";
          const end = kw.lineterminator ?? "\r\n";
          const cell = (v) => {
            const s = v === null ? "" : py.str(v);
            return kw.quoting === 1 ||
              (kw.quoting === 2 && !isNum(v)) ||
              new RegExp(`["\r\n${sep === "\t" ? "\t" : "\\" + sep}]`).test(s)
              ? `"${s.replace(/"/g, '""')}"`
              : s;
          };
          return (l) => {
            const text = l.map(cell).join(sep) + end;
            py.call(py.attr(f, "write"), [text]);
            return text.length;
          };
        };
        return new Module("csv", {
          QUOTE_ALL: 1,
          QUOTE_MINIMAL: 0,
          QUOTE_NONNUMERIC: 2,
          QUOTE_NONE: 3,
          reader: ([f], kw) => lazy("_csv.reader", () => parse1(f, kw)),
          DictReader: ([f, names1], kw) => {
            const rows = parse1(f, kw);
            let names = names1 || kw.fieldnames || null;
            const head = () => {
              if (names) return names;
              const r = rows.next();
              return (names = r.done ? [] : r.value);
            };
            const self = lazy("csv.DictReader", function* () {
              const h = head();
              for (const r of rows)
                if (r.length)
                  yield new D(
                    py,
                    [...h]
                      .map((k, i) => [k, r[i] ?? null])
                      .concat(r.length > h.length ? [[null, r.slice(h.length)]] : []),
                  );
            });
            return Object.assign(self, { getAttr: (n) => (n === "fieldnames" ? head() : undefined) });
          },
          writer: ([f], kw) => {
            const row = writer(f, kw);
            return thing("_csv.writer", {
              writerow: ([l]) => row([...py.iter(l)]),
              writerows: ([l]) => void [...py.iter(l)].forEach((r) => row([...py.iter(r)])),
            });
          },
          DictWriter: ([f, names1], kw) => {
            const names = [...(names1 || kw.fieldnames)];
            const row = writer(f, kw);
            const one = (d) => {
              const extra = d.list.map((e) => e[0]).filter((k) => !names.includes(k));
              if (extra.length && kw.extrasaction !== "ignore")
                throw py.err(
                  "ValueError",
                  `dict contains fields not in fieldnames: ${extra.map((k) => py.repr(k)).join(", ")}`,
                );
              return row(names.map((n) => d.get(n) ?? kw.restval ?? ""));
            };
            return thing("csv.DictWriter", {
              writeheader: () => row(names),
              writerow: ([d]) => one(d),
              writerows: ([l]) => void [...py.iter(l)].forEach(one),
              fieldnames: names,
            });
          },
        });
      },
      "urllib": () => new Module("urllib"),
      "urllib.parse": () =>
        new Module("urllib.parse", {
          quote: ([s]) => encodeURIComponent(s).replace(/%2F/g, "/"),
          unquote: ([s]) => decodeURIComponent(s),
          urlencode: ([d]) =>
            (d instanceof D ? d.list : [...d])
              .map((e) => [...e].map((x) => encodeURIComponent(py.str(x)).replace(/%20/g, "+")).join("="))
              .join("&"),
          urlparse: ([u]) => {
            const m = /^(?:(\w+):\/\/)?([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(u);
            const host1 = m[2].replace(/^.*@/, "");
            const v = named(
              "ParseResult",
              ["scheme", "netloc", "path", "params", "query", "fragment"],
              [m[1] || "", m[2], m[3], "", m[4] || "", m[5] || ""],
            );
            v.more = {
              hostname: host1.replace(/:\d*$/, "").toLowerCase() || null,
              port: /:\d+$/.test(host1) ? Number(/:(\d+)$/.exec(host1)[1]) : null,
              username: m[2].includes("@") ? m[2].split("@")[0].split(":")[0] : null,
              password: /:.*@/.test(m[2]) ? m[2].split("@")[0].split(":")[1] : null,
              geturl: () => u,
            };
            return v;
          },
          urljoin: ([a1, b1]) => {
            const m = /^([a-z][\w+.-]*:)?(\/\/[^/?#]*)?([^?#]*)/i.exec(a1);
            if (/^[a-z][\w+.-]*:/i.test(b1)) return b1;
            if (b1.startsWith("//")) return (m[1] || "") + b1;
            const origin = (m[1] || "") + (m[2] || "");
            if (!b1) return a1;
            if (b1.startsWith("?") || b1.startsWith("#")) return origin + m[3] + b1;
            const [, p1, rest] = /^([^?#]*)(.*)$/s.exec(b1);
            const dir = m[3].slice(0, m[3].lastIndexOf("/") + 1) || "/";
            const full = VFS.norm(p1.startsWith("/") ? p1 : dir + p1, "/");
            return origin + full + (/(^|\/)\.{0,2}$/.test(p1) && full !== "/" ? "/" : "") + rest;
          },
          quote_plus: ([s]) => encodeURIComponent(s).replace(/%20/g, "+"),
          unquote_plus: ([s]) => decodeURIComponent(s.replace(/\+/g, " ")),
          parse_qsl: ([q], kw) => pairs(q, kw).map((e) => tuple(e)),
          parse_qs: ([q], kw) => {
            const d = new D(py);
            for (const [k, v] of pairs(q, kw)) d.has(k) ? d.get(k).push(v) : d.set(k, [v]);
            return d;
          },
        }),
      "urllib.error": () => new Module("urllib.error", { URLError: errors.URLError, HTTPError: errors.HTTPError }),
      "urllib.request": () => {
        const urlopen = ([u]) => {
          const url = u && u.url ? u.url : u;
          const r = world_(url, "GET");
          if (r.error) {
            const w = why(r.error);
            throw py.err(errors.URLError, undefined, {
              reason:
                w === "name"
                  ? "[Errno -2] Name or service not known"
                  : w === "timeout"
                    ? "timed out"
                    : "[Errno 111] Connection refused",
            });
          }
          const text = String(r.body || "");
          if (r.status >= 400)
            throw py.err(errors.HTTPError, undefined, {
              code: r.status,
              reason:
                { 404: "Not Found", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable" }[
                  r.status
                ] || "Error",
              read: () => bytesOf(text),
            });
          const self = thing(
            "http.client.HTTPResponse",
            {
              read: () => bytesOf(text),
              status: r.status,
              code: r.status,
              getcode: () => r.status,
              headers: new D(py, [["Content-Type", r.type || "text/html"]]),
              __enter__: () => self,
              __exit__: () => false,
              close: () => null,
            },
            { lines: () => text.split("\n").map((l) => bytesOf(l + "\n")) },
          );
          return self;
        };
        return new Module("urllib.request", { urlopen, Request: ([url]) => ({ url, typeName: "Request" }) });
      },
      "http": () => new Module("http", { HTTPStatus: thing("HTTPStatus", { OK: 200, NOT_FOUND: 404 }) }),
      "http.server": web.httpServer,
      "socketserver": web.socketServer,
      "statistics": () => {
        const list = ([l]) => [...py.iter(l)].map(nv);
        const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
        return new Module("statistics", {
          mean: (a) => {
            const m = mean(list(a));
            return Number.isInteger(m) && [...py.iter(a[0])].every((x) => typeof x === "number") ? m : new F(m);
          },
          median: (a) => {
            const s = list(a).sort((x, y) => x - y);
            const m = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
            return s.length % 2 && Number.isInteger(m) ? m : new F(m);
          },
          stdev: (a) => {
            const s = list(a);
            const m = mean(s);
            return new F(Math.sqrt(s.reduce((x, y) => x + (y - m) ** 2, 0) / (s.length - 1)));
          },
        });
      },
      "pprint": () => {
        // over 80 columns: one value in a line, the keys of a dict in order
        const show = (v, pad, more, width) => {
          const flat = plain1(v);
          if (pad + flat.length + more <= width) return flat;
          const lines = (open1, rows, close1) => open1 + rows.join(",\n" + " ".repeat(pad + 1)) + close1;
          if (v instanceof D && v.m.size)
            return lines(
              "{",
              keys(v).map(([k, x], i, all) => {
                const key = `${py.repr(k)}: `;
                return key + show(x, pad + 1 + key.length, i === all.length - 1 ? more + 1 : 1, width);
              }),
              "}",
            );
          if (Array.isArray(v) && v.length)
            return lines(
              v instanceof T ? "(" : "[",
              [...v].map((x, i) => show(x, pad + 1, i === v.length - 1 ? more + 1 : 1, width)),
              v instanceof T ? ")" : "]",
            );
          return flat;
        };
        const keys = (d) => {
          try {
            return d.list.slice().sort((x, y) => py.order(x[0], y[0]));
          } catch (e) {
            return d.list;
          }
        };
        const plain1 = (v) =>
          v instanceof D && !v.kind
            ? `{${keys(v)
                .map(([k, x]) => `${py.repr(k)}: ${plain1(x)}`)
                .join(", ")}}`
            : Array.isArray(v) && !(v instanceof T)
              ? `[${v.map(plain1).join(", ")}]`
              : py.repr(v);
        return new Module("pprint", {
          pprint: ([v], kw) => void o.out(show(v, 0, 0, kw.width ?? 80) + "\n"),
          pformat: ([v], kw) => show(v, 0, 0, kw.width ?? 80),
        });
      },
      "getpass": () =>
        new Module("getpass", {
          getuser: () => sh.user,
          getpass: ([ask = "Password: "]) => {
            const v = py.builtins.input([ask]);
            o.out("\n");
            return v;
          },
        }),
      "contextlib": () => {
        const closing = (v, f) => thing("contextlib.closing", { __enter__: () => v, __exit__: () => (f(), false) });
        return new Module("contextlib", {
          suppress: (cls) =>
            thing("contextlib.suppress", {
              __enter__: () => null,
              __exit__: ([c]) => !!c && cls.some((x) => c.is(x)),
            }),
          nullcontext: ([v = null]) => closing(v, () => null),
          closing: ([v]) => closing(v, () => py.call(py.attr(v, "close"), [])),
          redirect_stdout: ([f]) => {
            const before = o.out;
            return thing("contextlib.redirect_stdout", {
              __enter__: () => {
                o.out = (t1) => void py.call(py.attr(f, "write"), [t1]);
                return f;
              },
              __exit__: () => ((o.out = before), false),
            });
          },
          contextmanager: ([f]) =>
            method(
              Object.assign(
                (args, kw) => {
                  const g = py.call(f, args, kw);
                  return thing("contextlib._GeneratorContextManager", {
                    __enter__: () => {
                      const r = g.next();
                      if (r.done) throw py.err("RuntimeError", "generator didn't yield");
                      return r.value;
                    },
                    __exit__: ([type, value]) => {
                      if (!type) {
                        if (!g.next().done) throw py.err("RuntimeError", "generator didn't stop");
                        return false;
                      }
                      try {
                        if (!g.run("throw", value.trace || new PyErr(value, [])).done)
                          throw py.err("RuntimeError", "generator didn't stop after throw()");
                        return true;
                      } catch (e) {
                        if (e instanceof PyErr && e.obj === value) return false;
                        throw e;
                      }
                    },
                  });
                },
                { pyName: f.name },
              ),
            ),
        });
      },
      "queue": () => {
        const Empty = errorClass("Empty", ERRORS.Exception, "queue");
        const Full = errorClass("Full", ERRORS.Exception, "queue");
        const make =
          (name, take) =>
          ([n = 0], kw) => {
            const all = [];
            const max = kw.maxsize ?? n;
            const get = (soft) => () => {
              if (all.length) return take(all);
              if (soft) throw py.err(Empty);
              throw new Endless(); // it waits for ever: nothing else runs that could put something in
            };
            return thing(`queue.${name}`, {
              put: ([x]) => {
                if (max > 0 && all.length >= max) throw new Endless();
                all.push(x);
              },
              put_nowait: ([x]) => {
                if (max > 0 && all.length >= max) throw py.err(Full);
                all.push(x);
              },
              get: (a1, kw1) => get(a1[0] === false || kw1.block === false || kw1.timeout !== undefined)(),
              get_nowait: get(true),
              empty: () => !all.length,
              full: () => max > 0 && all.length >= max,
              qsize: () => all.length,
              task_done: () => null,
              join: () => null,
            });
          };
        const least = (all) =>
          all.splice(
            all.reduce((b1, x, i) => (py.order(x, all[b1]) < 0 ? i : b1), 0),
            1,
          )[0];
        return new Module("queue", {
          Queue: make("Queue", (all) => all.shift()),
          SimpleQueue: make("SimpleQueue", (all) => all.shift()),
          LifoQueue: make("LifoQueue", (all) => all.pop()),
          PriorityQueue: make("PriorityQueue", least),
          Empty,
          Full,
        });
      },
      "heapq": () => {
        // the same places in the list as in CPython
        const down = (h, from, at1) => {
          const x = h[at1];
          while (at1 > from) {
            const up = (at1 - 1) >> 1;
            if (py.order(x, h[up]) >= 0) break;
            h[at1] = h[up];
            at1 = up;
          }
          h[at1] = x;
        };
        const up1 = (h, at1) => {
          const from = at1;
          const x = h[at1];
          let c = 2 * at1 + 1;
          while (c < h.length) {
            if (c + 1 < h.length && py.order(h[c], h[c + 1]) >= 0) c++;
            h[at1] = h[c];
            at1 = c;
            c = 2 * at1 + 1;
          }
          h[at1] = x;
          down(h, from, at1);
        };
        const pop = ([h]) => {
          if (!h.length) throw py.err("IndexError", "index out of range");
          const last = h.pop();
          if (!h.length) return last;
          const first = h[0];
          h[0] = last;
          up1(h, 0);
          return first;
        };
        return new Module("heapq", {
          heappush: ([h, x]) => (h.push(x), void down(h, 0, h.length - 1)),
          heappop: pop,
          heapify: ([h]) => {
            for (let i = (h.length >> 1) - 1; i >= 0; i--) up1(h, i);
          },
          nlargest: ([n, l], kw) => py.builtins.sorted([l], { key: kw.key, reverse: true }).slice(0, n),
          nsmallest: ([n, l], kw) => py.builtins.sorted([l], { key: kw.key }).slice(0, n),
        });
      },
      "bisect": () => {
        const find = (l, x, right) => l.filter((y) => (right ? py.order(y, x) <= 0 : py.order(y, x) < 0)).length;
        return new Module("bisect", {
          bisect: ([l, x]) => find(l, x, true),
          bisect_right: ([l, x]) => find(l, x, true),
          bisect_left: ([l, x]) => find(l, x),
          insort: ([l, x]) => void l.splice(find(l, x, true), 0, x),
        });
      },
      "shlex": () => {
        const quoted = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'"'"'`)}'`);
        return new Module("shlex", {
          quote: ([s]) => quoted(s),
          join: ([l]) => [...py.iter(l)].map(quoted).join(" "),
          split: ([s]) => {
            const out = [];
            let word = null;
            let q = null;
            for (let i = 0; i < s.length; i++) {
              const c = s[i];
              if (q) {
                if (c === q) q = null;
                else if (c === "\\" && q === '"' && /["\\]/.test(s[i + 1])) word += s[++i];
                else word += c;
              } else if (c === "'" || c === '"') {
                q = c;
                word = word || "";
              } else if (c === "\\") word = (word || "") + (s[++i] || "");
              else if (/\s/.test(c)) {
                if (word !== null) out.push(word);
                word = null;
              } else word = (word || "") + c;
            }
            if (q) throw py.err("ValueError", "No closing quotation");
            return word === null ? out : out.concat(word);
          },
        });
      },
      "tempfile": () => {
        const name = (kw) =>
          `${kw.dir || "/tmp"}/${kw.prefix || "tmp"}${[...Array(8).keys()].map(() => "abcdefghijklmnopqrstuvwxyz0123456789_"[between(0, 36)]).join("")}${kw.suffix || ""}`;
        const file = (args, kw) => {
          const p = name(kw);
          const f = open([p, args[0] || kw.mode || "w+b"], {});
          f.attrs.name = p;
          if (kw.delete !== false) {
            const leave = f.attrs.__exit__;
            f.attrs.__exit__ = (a1, k1) => {
              const r = leave(a1, k1);
              if (vfs.exists(p)) vfs.remove(p);
              return r;
            };
          }
          return f;
        };
        const dir = (kw) => {
          const p = name(kw);
          vfs.mkdirp(p, { owner: sh.user, group: host.primaryGroup(sh.user) });
          return p;
        };
        return new Module("tempfile", {
          gettempdir: () => "/tmp",
          mkdtemp: (a1, kw) => dir(kw),
          NamedTemporaryFile: file,
          TemporaryFile: file,
          TemporaryDirectory: (a1, kw) => {
            const p = dir(kw);
            const gone = () => void (vfs.exists(p) && vfs.remove(p, true));
            return thing("tempfile.TemporaryDirectory", {
              name: p,
              cleanup: gone,
              __enter__: () => p,
              __exit__: () => (gone(), false),
            });
          },
        });
      },
      "fnmatch": () => {
        const re1 = (p) =>
          new RegExp(
            `^${p
              .replace(/[.+^${}()|\\]/g, "\\$&")
              .replace(/\*/g, "[\\s\\S]*")
              .replace(/\?/g, "[\\s\\S]")
              .replace(/\[!/g, "[^")}$`,
          );
        return new Module("fnmatch", {
          fnmatch: ([s, p]) => re1(p).test(s),
          fnmatchcase: ([s, p]) => re1(p).test(s),
          filter: ([l, p]) => [...py.iter(l)].filter((s) => re1(p).test(s)),
        });
      },
      "ipaddress": () => {
        const num = (s) => {
          const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
          return m && m.slice(1).every((x) => Number(x) < 256)
            ? m.slice(1).reduce((a1, x) => a1 * 256 + Number(x), 0)
            : null;
        };
        const text = (n) => [24, 16, 8, 0].map((b1) => Math.floor(n / 2 ** b1) % 256).join(".");
        const inside = (n, net1) => {
          const [a1, len] = net1.split("/");
          return Math.floor(n / 2 ** (32 - len)) === Math.floor(num(a1) / 2 ** (32 - len));
        };
        const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "169.254.0.0/16"];
        const address = (n) =>
          thing(
            "ipaddress.IPv4Address",
            {
              is_private: PRIVATE.some((x) => inside(n, x)),
              is_loopback: inside(n, "127.0.0.0/8"),
              is_multicast: inside(n, "224.0.0.0/4"),
              is_global: !PRIVATE.some((x) => inside(n, x)),
              version: 4,
              packed: new Bytes(
                text(n)
                  .split(".")
                  .map((x) => String.fromCharCode(Number(x)))
                  .join(""),
              ),
            },
            {
              n,
              text: () => text(n),
              repr: () => `IPv4Address('${text(n)}')`,
              order: (x) => n - x.n,
              equals: (x) => x && x.n === n,
              key: () => "ip" + n,
              operate: (op, x) => (typeof x === "number" ? address(op === "+" ? n + x : n - x) : undefined),
            },
          );
        const network = (s, strict) => {
          const [ip, len = "32"] = String(s).split("/");
          const bits = /^\d+$/.test(len) ? Number(len) : num(len) === null ? 99 : 32 - Math.log2(2 ** 32 - num(len));
          const n = num(ip);
          if (n === null || bits > 32)
            throw py.err("ValueError", `${py.repr(s)} does not appear to be an IPv4 or IPv6 network`);
          const size = 2 ** (32 - bits);
          const from = Math.floor(n / size) * size;
          if (from !== n && strict) throw py.err("ValueError", `${s} has host bits set`);
          const t1 = `${text(from)}/${bits}`;
          const self = thing(
            "ipaddress.IPv4Network",
            {
              network_address: address(from),
              broadcast_address: address(from + size - 1),
              netmask: address(2 ** 32 - size),
              prefixlen: bits,
              num_addresses: size,
              with_netmask: `${text(from)}/${text(2 ** 32 - size)}`,
              is_private: PRIVATE.some((x) => inside(from, x)),
              version: 4,
              hosts: () =>
                lazy("generator", function* () {
                  const [a1, b1] = size > 2 ? [from + 1, from + size - 1] : [from, from + size];
                  for (let i = a1; i < b1; i++) yield address(i);
                }),
              subnets: (a1, kw) =>
                lazy("generator", function* () {
                  const to = kw.new_prefix ?? bits + (kw.prefixlen_diff ?? a1[0] ?? 1);
                  for (let i = from; i < from + size; i += 2 ** (32 - to)) yield network(`${text(i)}/${to}`, true);
                }),
              supernet: (a1, kw) => network(`${text(from)}/${kw.new_prefix ?? bits - 1}`, false),
              overlaps: ([x]) => from < x.from + x.count && x.from < from + size,
              subnet_of: ([x]) => from >= x.from && from + size <= x.from + x.count,
            },
            {
              from,
              count: size,
              text: () => t1,
              repr: () => `IPv4Network('${t1}')`,
              has: (x) => x.n >= from && x.n < from + size,
              size: () => size,
              getItem: (i) => address(i < 0 ? from + size + i : from + i),
              equals: (x) => x && x.from === from && x.count === size,
              key: () => "net" + t1,
              order: (x) => from - x.from || size - x.count,
              *[Symbol.iterator]() {
                for (let i = from; i < from + size; i++) yield address(i);
              },
            },
          );
          return self;
        };
        const ip1 = ([s]) => {
          const n = typeof s === "number" ? s : num(s);
          if (n === null) throw py.err("ValueError", `${py.repr(s)} does not appear to be an IPv4 or IPv6 address`);
          return address(n);
        };
        const net1 = ([s], kw) => network(s, kw.strict !== false);
        return new Module("ipaddress", {
          ip_address: ip1,
          IPv4Address: ip1,
          ip_network: net1,
          IPv4Network: net1,
          ip_interface: ([s]) =>
            thing(
              "ipaddress.IPv4Interface",
              { ip: ip1([s.split("/")[0]]), network: network(s, false) },
              { text: () => s },
            ),
        });
      },
      "configparser": () => {
        const NoSection = errorClass("NoSectionError", ERRORS.Exception, "configparser");
        const NoOption = errorClass("NoOptionError", ERRORS.Exception, "configparser");
        const ConfigParser = () => {
          const all = new Map([["DEFAULT", new Map()]]);
          const read = (t1) => {
            let at1 = null;
            for (const raw of t1.split("\n")) {
              const l = raw.trim();
              if (!l || /^[#;]/.test(l)) continue;
              const m = /^\[(.+)\]$/.exec(l);
              if (m) {
                at1 = all.get(m[1]) || new Map();
                all.set(m[1], at1);
                continue;
              }
              const [, k, v] = /^([^=:]+?)\s*(?:[=:]\s*(.*))?$/.exec(l) || [];
              if (k && at1) at1.set(k.toLowerCase(), v ?? null);
            }
          };
          const value = (s, k, or) => {
            if (!all.has(s)) {
              if (or !== undefined) return or;
              throw py.err(NoSection, `No section: ${py.repr(s)}`);
            }
            const v = all.get(s).has(k.toLowerCase())
              ? all.get(s).get(k.toLowerCase())
              : all.get("DEFAULT").get(k.toLowerCase());
            if (v === undefined) {
              if (or !== undefined) return or;
              throw py.err(NoOption, `No option ${py.repr(k)} in section: ${py.repr(s)}`);
            }
            return typeof v === "string" ? v.replace(/%\((\w+)\)s/g, (m, x) => value(s, x, "")) : v;
          };
          const typed = {
            get: (v) => v,
            getint: (v) => py.builtins.int([v], {}),
            getfloat: (v) => py.builtins.float([v], {}),
            getboolean: (v) => {
              if (/^(1|yes|true|on)$/i.test(v)) return true;
              if (/^(0|no|false|off)$/i.test(v)) return false;
              throw py.err("ValueError", `Not a boolean: ${v}`);
            },
          };
          const names = (s) => [...new Set([...all.get(s).keys(), ...all.get("DEFAULT").keys()])];
          const section = (s) =>
            thing(
              "configparser.SectionProxy",
              Object.assign(
                Object.fromEntries(
                  Object.entries(typed).map(([n, f]) => [
                    n,
                    ([k, or = null], kw) => {
                      const v = value(s, k, null);
                      return v === null ? (kw.fallback ?? or) : f(v);
                    },
                  ]),
                ),
                { name: s, items: () => names(s).map((k) => tuple([k, value(s, k)])), keys: () => names(s) },
              ),
              {
                getItem: (k) => {
                  const v = value(s, k, null);
                  if (v === null) throw py.err("KeyError", k);
                  return v;
                },
                setItem: (k, v) => void all.get(s).set(k.toLowerCase(), v),
                has: (k) => names(s).includes(k.toLowerCase()),
                lines: () => names(s),
                repr: () => `<Section: ${s}>`,
              },
            );
          return thing(
            "configparser.ConfigParser",
            Object.assign(
              Object.fromEntries(
                Object.entries(typed).map(([n, f]) => [
                  n,
                  ([s, k], kw) => {
                    const v = value(s, k, "fallback" in kw ? P.NOTHING : undefined);
                    return v === P.NOTHING ? kw.fallback : f(v);
                  },
                ]),
              ),
              {
                read: ([p]) => {
                  const list = (Array.isArray(p) ? [...p] : [p]).filter((x) => vfs.isFile(at(x)) && sh.canRead(at(x)));
                  for (const x of list) read(vfs.read(at(x)) || "");
                  return list;
                },
                read_string: ([s]) => void read(s),
                read_file: ([f]) => void read([...py.iter(f)].join("")),
                read_dict: ([d]) => {
                  for (const [s, x] of d.list)
                    all.set(s, new Map(x.list.map(([k, v]) => [k.toLowerCase(), py.str(v)])));
                },
                sections: () => [...all.keys()].filter((s) => s !== "DEFAULT"),
                options: ([s]) => names(s),
                items: ([s]) => names(s).map((k) => tuple([k, value(s, k)])),
                has_section: ([s]) => all.has(s) && s !== "DEFAULT",
                has_option: ([s, k]) => all.has(s) && names(s).includes(k.toLowerCase()),
                add_section: ([s]) => void all.set(s, new Map()),
                set: ([s, k, v]) => void all.get(s).set(k.toLowerCase(), v),
                remove_section: ([s]) => all.delete(s),
                write: ([f]) => {
                  for (const [s, m] of all)
                    if (m.size || s !== "DEFAULT")
                      py.call(py.attr(f, "write"), [`[${s}]\n${[...m].map(([k, v]) => `${k} = ${v}\n`).join("")}\n`]);
                },
              },
            ),
            {
              getItem: (s) => {
                if (!all.has(s)) throw py.err("KeyError", s);
                return section(s);
              },
              setItem: (s, d) =>
                void all.set(s, new Map((d instanceof D ? d.list : []).map(([k, v]) => [k.toLowerCase(), py.str(v)]))),
              has: (s) => all.has(s),
              lines: () => ["DEFAULT"].concat([...all.keys()].filter((s) => s !== "DEFAULT")),
            },
          );
        };
        return new Module("configparser", {
          ConfigParser,
          RawConfigParser: ConfigParser,
          NoSectionError: NoSection,
          NoOptionError: NoOption,
        });
      },
      "zoneinfo": () => new Module("zoneinfo", { ZoneInfo: ([n]) => when.zoneOf(n) }),
      "calendar": () => {
        const days = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
        const first = (y, m) => (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
        const NAMES = "January February March April May June July August September October November December".split(
          " ",
        );
        return new Module("calendar", {
          monthrange: ([y, m]) => tuple([first(y, m), days(y, m)]),
          isleap: ([y]) => days(y, 2) === 29,
          weekday: ([y, m, d]) => (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7,
          month_name: [""].concat(NAMES),
          month_abbr: [""].concat(NAMES.map((n) => n.slice(0, 3))),
          day_name: "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split(" "),
          day_abbr: "Mon Tue Wed Thu Fri Sat Sun".split(" "),
          month: ([y, m]) => {
            const cells = Array(first(y, m))
              .fill("  ")
              .concat([...Array(days(y, m)).keys()].map((d) => String(d + 1).padStart(2)));
            const rows = [];
            for (let i = 0; i < cells.length; i += 7)
              rows.push(
                cells
                  .slice(i, i + 7)
                  .join(" ")
                  .trimEnd(),
              );
            const head = `${NAMES[m - 1]} ${y}`;
            return `${" ".repeat(Math.floor((20 - head.length) / 2))}${head}\nMo Tu We Th Fr Sa Su\n${rows.join("\n")}\n`;
          },
        });
      },
      "html": () =>
        new Module("html", {
          escape: ([s]) =>
            s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" })[c]),
          unescape: ([s]) =>
            s.replace(
              /&(amp|lt|gt|quot|#x27|#39);/g,
              (m, n) => ({ "amp": "&", "lt": "<", "gt": ">", "quot": '"', "#x27": "'", "#39": "'" })[n],
            ),
        }),
      "types": () =>
        new Module("types", {
          SimpleNamespace: (a1, kw) => {
            const attrs = Object.assign({}, kw);
            return thing("types.SimpleNamespace", attrs, {
              repr: () =>
                `namespace(${Object.entries(attrs)
                  .map(([k, v]) => `${k}=${py.repr(v)}`)
                  .join(", ")})`,
              equals: (x) =>
                x &&
                x.typeName === "types.SimpleNamespace" &&
                py.equal(new D(py, Object.entries(attrs)), new D(py, Object.entries(x.attrs))),
            });
          },
        }),
      "errno": () =>
        new Module("errno", {
          ENOENT: 2,
          EACCES: 13,
          EEXIST: 17,
          ENOTDIR: 20,
          EISDIR: 21,
          ENOSPC: 28,
          EPIPE: 32,
          EADDRINUSE: 98,
          ECONNREFUSED: 111,
          ETIMEDOUT: 110,
        }),
      "timeit": () =>
        new Module("timeit", {
          default_timer: () => py.call(py.load("time").attrs.perf_counter, []),
          timeit: ([f], kw) => {
            if (typeof f !== "string") py.call(f, []);
            return new F(((kw.number || 1000000) / 1e6) * 0.0432);
          },
        }),
      "asyncio": () => {
        // a coroutine has already run when somebody waits for it: one after the other
        const wait = ([c]) => c;
        const loop = thing("asyncio.unix_events._UnixSelectorEventLoop", {
          run_until_complete: wait,
          close: () => null,
          run_forever: () => {
            throw new Endless();
          },
        });
        const done = (v) =>
          thing("_asyncio.Task", { result: () => v, done: () => true, cancel: () => false }, { awaited: v });
        const value = (x) => (x && "awaited" in Object(x) ? x.awaited : x);
        return new Module("asyncio", {
          run: ([c]) => value(c),
          sleep: ([s, v = null]) => (sleep(s), v),
          gather: (l) => l.map(value),
          create_task: ([c]) => done(c),
          ensure_future: ([c]) => done(c),
          wait_for: ([c]) => value(c),
          to_thread: ([f, ...a1], kw) => py.call(f, a1, kw),
          get_event_loop: () => loop,
          new_event_loop: () => loop,
          Lock: () =>
            thing("asyncio.Lock", {
              __aenter__: () => null,
              __aexit__: () => false,
              __enter__: () => null,
              __exit__: () => false,
            }),
          Queue: (a1, kw) => py.call(py.load("queue").attrs.Queue, a1, kw),
          TimeoutError: ERRORS.TimeoutError,
          CancelledError: errorClass("CancelledError", ERRORS.BaseException, "asyncio.exceptions"),
        });
      },
      /* ---- after pip install */
      "flask": third("flask", web.flask),
      "flask_cors": third("flask_cors", web.cors),
      "werkzeug": third("werkzeug", () => new Module("werkzeug", { __version__: "3.1.3" })),
      "werkzeug.utils": third("werkzeug", web.werkzeugUtils),
      "werkzeug.security": third("werkzeug", web.werkzeugSecurity),
      "fastapi": third("fastapi", web.fastapi),
      "uvicorn": third("uvicorn", web.uvicorn),
      "redis": third("redis", redisModule),
      "psycopg2": third("psycopg2", () => postgres("psycopg2")),
      "psycopg": third("psycopg", () => postgres("psycopg")),
      "requests": third("requests", requestsModule),
      "yaml": third("yaml", () => {
        const load = ([t]) =>
          pyJson(py, IG.yaml.parse(textOf(t && t.attrs && t.attrs.read ? t.attrs.read([]) : t), { py: true }));
        const plain = (v) =>
          v instanceof D
            ? Object.fromEntries(v.list.map(([k, x]) => [py.str(k), plain(x)]))
            : Array.isArray(v)
              ? [...v].map(plain)
              : v instanceof F
                ? v.v
                : v;
        return new Module("yaml", {
          safe_load: load,
          load,
          dump: ([v]) => IG.yaml.stringify(plain(v)),
          safe_dump: ([v]) => IG.yaml.stringify(plain(v)),
          YAMLError: errorClass("YAMLError", ERRORS.Exception, "yaml"),
        });
      }),
      "dotenv": third(
        "dotenv",
        () =>
          new Module("dotenv", {
            load_dotenv: ([p = ".env"]) => {
              for (const l of (vfs.read(at(p)) || "").split("\n")) {
                const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(l);
                if (m && !environ.has(m[1])) environ.set(m[1], m[2].replace(/^(["'])(.*)\1$/, "$2"));
              }
              return vfs.isFile(at(p));
            },
          }),
      ),
    };
    std["redis.exceptions"] = () => {
      const m = py.tryLoad("redis");
      return m && m.attrs.exceptions;
    };
    std["requests.exceptions"] = () => {
      const m = py.tryLoad("requests");
      return m && m.attrs.exceptions;
    };
    std["psycopg2.extras"] = () => {
      const m = py.tryLoad("psycopg2");
      return m && m.attrs.extras;
    };
    std["fastapi.responses"] = web.responses;
    std.pydantic = third("pydantic", web.pydantic);
    std.__web = web;
    std["concurrent.futures"] = () => {
      const future = (f, a, kw) => {
        let v = null;
        let bad = null;
        try {
          v = py.call(f, a, kw);
        } catch (e) {
          if (!(e instanceof PyErr)) throw e;
          bad = e;
        }
        return thing("concurrent.futures._base.Future", {
          result: () => {
            if (bad) throw bad;
            return v;
          },
          done: () => true,
          exception: () => (bad ? bad.obj : null),
        });
      };
      const pool = () => {
        const self = thing("concurrent.futures.thread.ThreadPoolExecutor", {
          submit: ([f, ...a], kw) => future(f, a, kw),
          map: ([f, ...l]) => {
            const all = [...py.builtins.map([f, ...l], {})];
            return lazy("generator", () => all[Symbol.iterator]());
          },
          shutdown: () => null,
          __enter__: () => self,
          __exit__: () => false,
        });
        return self;
      };
      return new Module("concurrent.futures", {
        ThreadPoolExecutor: pool,
        ProcessPoolExecutor: pool,
        as_completed: ([l]) => lazy("generator", () => [...py.iter(l)][Symbol.iterator]()),
        wait: ([l]) => named("DoneAndNotDoneFutures", ["done", "not_done"], [new S(py, py.iter(l)), new S(py)]),
      });
    };
    std.concurrent = () => new Module("concurrent", { futures: py.tryLoad("concurrent.futures") });
    std.__open = open;
    // a module of Python that is not here says so; one that is not installed is missing as on a real host
    for (const n of STDLIB)
      if (!(n in std))
        std[n] = () => {
          o.err(
            IG.t("ℹ このシミュレータの Python は標準ライブラリの一部だけに対応しています（{0} はありません）。\n", {
              0: n,
            }),
          );
          return null;
        };
    // import urllib.request also gives urllib
    const top = std.urllib;
    std.urllib = () => {
      const m = top();
      for (const k of ["parse", "error", "request"]) m.attrs[k] = py.tryLoad("urllib." + k);
      return m;
    };
    const http = std.http;
    std.http = () => {
      const m = http();
      m.attrs.server = py.tryLoad("http.server");
      return m;
    };
    return std;
  };
  IG.pylib.PACKAGES = PACKAGES;
  IG.pylib.STDLIB = STDLIB;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
