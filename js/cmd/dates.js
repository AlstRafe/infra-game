/* Dates and time zones of the terminal: `date` with GNU's words for a day ("next monday", "2 days ago 10:30"),
 * strftime, and the zones of timedatectl and TZ=. The clock of every simulated server runs in UTC. */
(function (IG) {
  "use strict";
  const C = (IG.commands = IG.commands || {});
  const DAY = 86400e3;
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  /* ================================================================ zones */
  // a zone's letters in winter and in summer; any other zone is written as its offset ("+08"), as tzdata does
  const CENTRAL = "Amsterdam Berlin Brussels Copenhagen Madrid Oslo Paris Prague Rome Stockholm Vienna Warsaw Zurich";
  const LETTERS = Object.assign(
    {
      "Asia/Tokyo": ["JST"],
      "Asia/Seoul": ["KST"],
      "Asia/Shanghai": ["CST"],
      "Asia/Taipei": ["CST"],
      "Asia/Hong_Kong": ["HKT"],
      "Asia/Kolkata": ["IST"],
      "Europe/London": ["GMT", "BST"],
      "Europe/Dublin": ["GMT", "IST"],
      "America/New_York": ["EST", "EDT"],
      "America/Toronto": ["EST", "EDT"],
      "America/Chicago": ["CST", "CDT"],
      "America/Denver": ["MST", "MDT"],
      "America/Los_Angeles": ["PST", "PDT"],
      "Australia/Sydney": ["AEST", "AEDT"],
    },
    ...CENTRAL.split(" ").map((city) => ({ [`Europe/${city}`]: ["CET", "CEST"] })),
  );
  const UTC = { name: "Etc/UTC", off: 0, abbr: "UTC" };
  /** @type {Map<string, Intl.DateTimeFormat>} */
  const clocks = new Map();
  /** Minutes a zone is ahead of UTC at `t`; a RangeError when there is no such zone. */
  function offset(name, t) {
    if (!clocks.has(name)) {
      const two = /** @type {const} */ ("numeric");
      clocks.set(
        name,
        new Intl.DateTimeFormat("en-US", {
          timeZone: name,
          hourCycle: "h23",
          year: two,
          month: two,
          day: two,
          hour: two,
          minute: two,
          second: two,
        }),
      );
    }
    /** @type {Record<string, number>} */
    const p = {};
    for (const x of clocks.get(name).formatToParts(t)) p[x.type] = Number(x.value);
    return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t) / 60e3);
  }
  const signed = (off, colon = "") => {
    const a = Math.abs(off);
    return `${off < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}${colon}${String(a % 60).padStart(2, "0")}`;
  };
  /** The zone called `name` as it is at `t`, or null: Asia/Tokyo, UTC, and POSIX's JST-9. */
  function zone(name, t) {
    if (/^(Etc\/)?(UTC|GMT|UCT|Zulu)$|^$/.test(name)) return UTC;
    const posix = /^([A-Za-z]{3,})([+-]?\d{1,2})(?::(\d\d))?$/.exec(name);
    if (posix) {
      const west = Number(posix[2]) * 60 + Math.sign(Number(posix[2])) * Number(posix[3] || 0);
      return { name, off: west ? -west : 0, abbr: posix[1] };
    }
    if (!name.includes("/")) return null;
    try {
      const off = offset(name, t);
      const year = new Date(t).getUTCFullYear();
      const winter = Math.min(offset(name, Date.UTC(year, 0, 1)), offset(name, Date.UTC(year, 6, 1)));
      const own = LETTERS[name];
      return { name, off, abbr: own ? own[off > winter ? 1 : 0] || own[0] : signed(off).replace(/00$/, "") };
    } catch {
      return null; // Intl knows no such zone
    }
  }
  IG.zone = zone;
  IG.zoneOffset = signed;
  /** The names `timedatectl list-timezones` gives. */
  IG.zoneNames = () =>
    [...new Set([...Object.keys(LETTERS), ...((Intl.supportedValuesOf && Intl.supportedValuesOf("timeZone")) || [])])]
      .concat("Etc/UTC", "UTC")
      .sort();
  /** The zone a command writes its times in: TZ=, else the server's (timedatectl set-timezone). */
  IG.zoneFor = (ctx, t) => {
    if (ctx.env && ctx.env.TZ !== undefined) {
      const name = String(ctx.env.TZ).replace(/^:/, "");
      return zone(name, t) || Object.assign({}, UTC, { abbr: (/^[A-Za-z]+/.exec(name) || ["UTC"])[0] });
    }
    return (ctx.host && ctx.host.tz && zone(ctx.host.tz, t)) || UTC;
  };

  /* ================================================================ writing a date */
  /** `fmt` of date(1) for the time `t`, in UTC or in a zone from IG.zone(). */
  function strftime(fmt, t, at = UTC) {
    const d = new Date(t + at.off * 60e3);
    const Y = d.getUTCFullYear(),
      m = d.getUTCMonth(),
      day = d.getUTCDate(),
      H = d.getUTCHours(),
      M = d.getUTCMinutes(),
      S = d.getUTCSeconds(),
      w = d.getUTCDay();
    const yday = Math.floor((Date.UTC(Y, m, day) - Date.UTC(Y, 0, 1)) / DAY);
    // ISO 8601: a week belongs to the year of its Thursday
    const thursday = new Date(Date.UTC(Y, m, day + 4 - (w || 7)));
    const isoYear = thursday.getUTCFullYear();
    const isoWeek = Math.floor((thursday.getTime() - Date.UTC(isoYear, 0, 1)) / (7 * DAY)) + 1;
    /** [value, width, padding] for numbers, a string for words */
    const part = (k) => {
      switch (k) {
        case "Y":
          return [Y, 1, "0"];
        case "C":
          return [Math.floor(Y / 100), 2, "0"];
        case "y":
          return [Y % 100, 2, "0"];
        case "G":
          return [isoYear, 1, "0"];
        case "g":
          return [isoYear % 100, 2, "0"];
        case "m":
          return [m + 1, 2, "0"];
        case "d":
          return [day, 2, "0"];
        case "e":
          return [day, 2, " "];
        case "H":
          return [H, 2, "0"];
        case "k":
          return [H, 2, " "];
        case "I":
          return [((H + 11) % 12) + 1, 2, "0"];
        case "l":
          return [((H + 11) % 12) + 1, 2, " "];
        case "M":
          return [M, 2, "0"];
        case "S":
          return [S, 2, "0"];
        case "j":
          return [yday + 1, 3, "0"];
        case "u":
          return [w || 7, 1, "0"];
        case "w":
          return [w, 1, "0"];
        case "U":
          return [Math.floor((yday + 7 - w) / 7), 2, "0"];
        case "W":
          return [Math.floor((yday + 7 - ((w + 6) % 7)) / 7), 2, "0"];
        case "V":
          return [isoWeek, 2, "0"];
        case "q":
          return [Math.floor(m / 3) + 1, 1, "0"];
        case "s":
          return [Math.floor(t / 1000), 1, "0"];
        case "N":
          return String(Math.floor(t % 1000) * 1e6).padStart(9, "0");
        case "p":
          return H < 12 ? "AM" : "PM";
        case "P":
          return H < 12 ? "am" : "pm";
        case "a":
          return DAYS[w].slice(0, 3);
        case "A":
          return DAYS[w];
        case "b":
        case "h":
          return MONTHS[m].slice(0, 3);
        case "B":
          return MONTHS[m];
        case "Z":
          return at.abbr;
        case "z":
          return signed(at.off);
        case ":z":
          return signed(at.off, ":");
        case "n":
          return "\n";
        case "t":
          return "\t";
        case "%":
          return "%";
      }
      return null;
    };
    const whole = {
      F: "%Y-%m-%d",
      T: "%H:%M:%S",
      X: "%H:%M:%S",
      R: "%H:%M",
      D: "%m/%d/%y",
      x: "%m/%d/%y",
      r: "%I:%M:%S %p",
      c: "%a %b %e %H:%M:%S %Y",
    };
    return String(fmt)
      .replace(/%([FTXRDxrc])/g, (_, k) => whole[k])
      .replace(/%([-_0^#]?)(\d*)(:z|[a-zA-Z%])/g, (all, flag, width, k) => {
        const p = part(k);
        if (p === null) return all;
        if (!Array.isArray(p)) return flag === "^" ? p.toUpperCase() : width ? p.padStart(+width, " ") : p;
        const pad = flag === "_" ? " " : flag === "0" ? "0" : String(p[2]);
        return flag === "-" ? String(p[0]) : String(p[0]).padStart(+width || +p[1], pad);
      });
  }
  IG.strftime = strftime;

  /* ================================================================ reading a date */
  const UNIT = "(sec|second|min|minute|hour|day|week|fortnight|month|year)s?";
  /** GNU's words for a time, counted from `now`: a date, a time of day, "next monday", "last month", "2 days ago", and
   *  any of them together. NaN when a word is not understood. The answer is in ms since 1970. */
  function parseDate(text, now, at = UTC) {
    let s = String(text === undefined || text === null ? "" : text)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
    if (/^@-?\d+(\.\d+)?$/.test(s)) return Number(s.slice(1)) * 1000;
    const shift = at.off * 60e3; // the words mean the zone's wall clock
    const d = new Date(now + shift);
    let zoneShift = shift;
    let dated = false; // a day was named: its time is midnight unless one is given
    let timed = false;
    const month = (word) => MONTHS.findIndex((x) => x.toLowerCase().startsWith(word.slice(0, 3)));
    let bad = false;
    const setDay = (y, m, day) => {
      if (m < 0 || m > 11 || day < 1 || day > new Date(Date.UTC(y, m + 1, 0)).getUTCDate()) bad = true;
      d.setUTCFullYear(y, m, day);
      dated = true;
    };
    const setTime = (h, m, sec, half) => {
      if (half) h = (h % 12) + (half === "pm" ? 12 : 0);
      if (h > 24 || m > 59 || sec > 60) bad = true;
      d.setUTCHours(h, m, sec, 0);
      timed = true;
    };
    const moves = [];
    const step = (n, unit) => moves.push([n, unit]);
    const NAMES = MONTHS.map((x) => x.toLowerCase()).join("|");
    const SHORT = MONTHS.map((x) => x.slice(0, 3).toLowerCase()).join("|");
    const WEEK =
      DAYS.map((x) => x.toLowerCase()).join("|") + "|" + DAYS.map((x) => x.slice(0, 3).toLowerCase()).join("|");
    /** @type {[RegExp, (m: RegExpExecArray) => void][]} */
    const RULES = [
      [/^(\d{4})-(\d\d?)-(\d\d?)(?:t(?=\d)| |$)/, (m) => setDay(+m[1], +m[2] - 1, +m[3])],
      [/^(\d{4})(\d\d)(\d\d)(?: |$)/, (m) => setDay(+m[1], +m[2] - 1, +m[3])],
      [/^(\d\d?)\/(\d\d?)(?:\/(\d{4}))?(?: |$)/, (m) => setDay(m[3] ? +m[3] : d.getUTCFullYear(), +m[1] - 1, +m[2])],
      [/^(\d\d?):(\d\d)(?::(\d\d)(?:[.,]\d+)?)? ?(am|pm)?/, (m) => setTime(+m[1], +m[2], +(m[3] || 0), m[4])],
      [/^(\d\d?) ?(am|pm)(?: |$)/, (m) => setTime(+m[1], 0, 0, m[2])],
      [
        new RegExp(`^(\\d\\d?)[ -]?(${NAMES}|${SHORT})\\.?(?:[ -](\\d{4}))?(?: |$)`),
        (m) => setDay(m[3] ? +m[3] : d.getUTCFullYear(), month(m[2]), +m[1]),
      ],
      [
        new RegExp(`^(${NAMES}|${SHORT})\\.? (\\d\\d?)(?:,? (\\d{4})(?!:))?(?: |$)`),
        (m) => setDay(m[3] ? +m[3] : d.getUTCFullYear(), month(m[1]), +m[2]),
      ],
      [/^(z|utc|gmt)(?: |$)/, () => (zoneShift = 0)],
      [/^([+-])(\d\d):?(\d\d)(?: |$)/, (m) => (zoneShift = (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + +m[3]) * 60e3)],
      [/^(now|today)(?: |$)/, () => {}],
      [/^yesterday(?: |$)/, () => step(-1, "day")],
      [/^tomorrow(?: |$)/, () => step(1, "day")],
      [/^midnight(?: |$)/, () => setTime(0, 0, 0)],
      [/^noon(?: |$)/, () => setTime(12, 0, 0)],
      [
        new RegExp(`^(?:(next|last|this) )?(${WEEK})(?: |$)`),
        (m) => {
          const want = DAYS.findIndex((x) => x.toLowerCase().startsWith(m[2].slice(0, 3)));
          const ahead = (want - d.getUTCDay() + 7) % 7;
          step(m[1] === "last" ? ahead - 7 : m[1] === "next" && ahead === 0 ? 7 : ahead, "day");
          dated = true;
        },
      ],
      [new RegExp(`^(next|last|this) ${UNIT}(?: |$)`), (m) => step({ next: 1, last: -1, this: 0 }[m[1]], m[2])],
      [
        new RegExp(`^([+-]?) ?(\\d+|an?) ?${UNIT}( ago)?(?: |$)`),
        (m) => step((/^a/.test(m[2]) ? 1 : +m[2]) * (m[1] === "-" ? -1 : 1) * (m[4] ? -1 : 1), m[3]),
      ],
      [new RegExp(`^${UNIT} ago(?: |$)`), (m) => step(-1, m[1])],
    ];
    while (s) {
      let hit = null;
      for (const [re, use] of RULES) {
        hit = re.exec(s);
        if (hit) {
          use(hit);
          s = s.slice(hit[0].length).trim();
          break;
        }
      }
      if (!hit || bad) return NaN;
    }
    if (dated && !timed) d.setUTCHours(0, 0, 0, 0);
    for (const [n, unit] of moves) {
      if (unit === "month") d.setUTCMonth(d.getUTCMonth() + n);
      else if (unit === "year") d.setUTCFullYear(d.getUTCFullYear() + n);
      else
        d.setTime(
          d.getTime() +
            n *
              {
                sec: 1e3,
                second: 1e3,
                min: 60e3,
                minute: 60e3,
                hour: 3600e3,
                day: DAY,
                week: 7 * DAY,
                fortnight: 14 * DAY,
              }[unit],
        );
    }
    return d.getTime() - zoneShift;
  }
  IG.parseDate = parseDate;

  /* ================================================================ date */
  const ISO = { date: "%F", hours: "%FT%H%:z", minutes: "%FT%R%:z", seconds: "%FT%T%:z", ns: "%FT%T,%N%:z" };
  const RFC = { date: "%F", seconds: "%F %T%:z", ns: "%F %T.%N%:z" };
  C.date = (argv, ctx) => {
    const now = ctx.shell.time(); // after a sleep in the background it is later
    let t = now;
    let fmt = null;
    let utc = false;
    const warn = [];
    const fail = (text) => ({ stdout: "", stderr: `date: ${text}\n`, code: 1 });
    const pick = (table, word, option) => {
      const key = Object.keys(table).find((k) => word && k.startsWith(word));
      if (key) return table[key];
      throw fail(
        `invalid argument ‘${word}’ for ‘${option}’\nValid arguments are:\n${Object.keys(table)
          .map((k) => `  - ‘${k}’`)
          .join("\n")}\nTry 'date --help' for more information.`,
      );
    };
    /** @type {string[]} */
    const words = [];
    try {
      for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const value = (long, short) => {
          if (a.startsWith(`--${long}=`)) return a.slice(long.length + 3);
          if (a === `--${long}` || a === `-${short}`) return argv[++i];
          return a.startsWith(`-${short}`) && !a.startsWith("--") ? a.slice(2) : undefined;
        };
        let v;
        if (a === "-u" || a === "--utc" || a === "--universal") utc = true;
        else if (a === "-R" || a === "--rfc-email" || a === "--rfc-822") fmt = "%a, %d %b %Y %H:%M:%S %z";
        else if (/^(-I|--iso-8601(=|$))/.test(a))
          fmt = pick(ISO, a.replace(/^(-I|--iso-8601=?)/, "") || "date", "--iso-8601");
        else if (a.startsWith("--rfc-3339=")) fmt = pick(RFC, a.slice(11), "--rfc-3339");
        else if ((v = value("date", "d")) !== undefined) words.push(v);
        else if ((v = value("reference", "r")) !== undefined) {
          const n = ctx.vfs.node(ctx.resolve(v));
          if (!n) return fail(`${v}: No such file or directory`);
          t = n.mtime;
        } else if ((v = value("set", "s")) !== undefined) {
          if (ctx.user !== "root") return fail("cannot set date: Operation not permitted");
          warn.push(IG.t("ℹ 訓練環境では時刻の変更は反映されません（timedatectl / chrony が管理）。"));
        } else if (a.startsWith("+")) {
          if (fmt !== null) return fail(`multiple output formats specified`);
          fmt = a.slice(1);
        } else if (a.startsWith("-") && a.length > 1)
          return fail(
            `${a.startsWith("--") ? `unrecognized option '${a}'` : `invalid option -- '${a[1]}'`}\nTry 'date --help' for more information.`,
          );
        else return fail(`invalid date ‘${a}’`);
      }
    } catch (e) {
      if (e && typeof e.code === "number") return e;
      throw e;
    }
    const zoneAt = (when) => (utc ? UTC : IG.zoneFor(ctx, when));
    if (words.length) {
      const said = words[words.length - 1];
      t = parseDate(said, now, zoneAt(now));
      if (isNaN(t)) return fail(`invalid date ‘${said}’`);
    }
    return {
      stdout: strftime(fmt === null ? "%a %b %e %H:%M:%S %Z %Y" : fmt, t, zoneAt(t)) + "\n",
      stderr: warn.map((x) => x + "\n").join(""),
      code: 0,
    };
  };

  /* ================================================================ cal, ncal */
  const today = (text) => `\x1b[7m${text}\x1b[0m`;
  /* One month as lines of 20 letters: `down` is ncal's way, a line for each day of the week. */
  function monthLines(y, m, now, { down = false, monday = false, year = true }) {
    const first = (new Date(Date.UTC(y, m, 1)).getUTCDay() + (monday ? 6 : 0)) % 7;
    const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const at = new Date(now);
    const isNow = (d) => at.getUTCFullYear() === y && at.getUTCMonth() === m && at.getUTCDate() === d;
    const day = (d) => {
      const text = d > 0 && d <= days ? String(d).padStart(2) : "  ";
      return isNow(d) ? today(text) : text;
    };
    const name = MONTHS[m] + (year ? ` ${y}` : "");
    const title = name.padStart(Math.floor((20 + name.length) / 2)).padEnd(20);
    const heads = [...Array(7).keys()].map((i) => DAYS[(i + (monday ? 1 : 0)) % 7].slice(0, 2));
    const rows = [...Array(6).keys()].map((w) => heads.map((_, i) => day(w * 7 + i - first + 1)));
    if (!down) return [title, heads.join(" "), ...rows.map((r) => r.join(" "))];
    return [title, ...heads.map((h, i) => `${h} ${rows.map((r) => r[i]).join(" ")}`)];
  }
  const calendar = (down) => (argv, ctx) => {
    const fail = (text) => ({ stdout: "", stderr: `cal: ${text}\n`, code: 1 });
    const now = ctx.world.now() + IG.zoneFor(ctx, ctx.world.now()).off * 60e3;
    let y = new Date(now).getUTCFullYear();
    let m = new Date(now).getUTCMonth();
    const words = [];
    let whole = false;
    let three = false;
    let monday = down;
    for (const a of argv) {
      if (/^-[a-zA-Z0-9]+$/.test(a))
        for (const ch of a.slice(1)) {
          if (ch === "y") whole = true;
          else if (ch === "3") three = true;
          else if (ch === "m" || ch === "M") monday = true;
          else if (ch === "s" || ch === "S") monday = false;
          else if (!"1hjbw".includes(ch)) return fail(`invalid option -- '${ch}'`);
        }
      else words.push(a);
    }
    if (words.length) {
      const last = words.pop();
      if (words.length) {
        const word = words.pop().toLowerCase();
        m = /^\d+$/.test(word) ? Number(word) - 1 : MONTHS.findIndex((x) => x.toLowerCase().startsWith(word));
        if (!(m >= 0 && m < 12)) return fail(`${word} is neither a month number (1..12) nor a name`);
      } else whole = true;
      if (!/^\d+$/.test(last) || +last < 1 || +last > 9999) return fail(`year \`${last}' not in range 1..9999`);
      y = Number(last);
    }
    const from = whole ? 0 : three ? m - 1 : m;
    const list = Array.from({ length: whole ? 12 : three ? 3 : 1 }, (_, i) => new Date(Date.UTC(y, from + i, 1)));
    const width = 20;
    const plain = (t) => t.replace(/\x1b\[\d*m/g, "");
    const lines = [];
    if (whole) lines.push(String(y).padStart(32));
    for (let i = 0; i < list.length; i += 3) {
      if (i) lines.push("");
      const months = list
        .slice(i, i + 3)
        .map((d) => monthLines(d.getUTCFullYear(), d.getUTCMonth(), now, { down, monday, year: !whole }));
      for (let k = 0; k < months[0].length; k++)
        lines.push(months.map((x) => x[k] + " ".repeat(Math.max(0, width - plain(x[k]).length))).join("  "));
    }
    return lines.map((l) => l.replace(/ +$/, "")).join("\n") + "\n";
  };
  C.cal = calendar(false);
  C.ncal = calendar(true);
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
