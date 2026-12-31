/* echo and printf of the shell. awk's printf is the same, with numbers of awk (doubles) in it. */
(function (IG) {
  "use strict";
  const B = IG.bash;
  const BUILTINS = IG.shellBuiltins;

  /* ================================================================ escapes */
  const ESCAPE = /\\(0[0-7]{0,3}|[0-7]{1,3}|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[abeEfnrtv\\c'"?])/g;
  const SIGNS = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
  // backslash escapes of echo -e, printf's format and %b. \c: nothing after it is printed (stop: no more output)
  function escapes(s, forEcho) {
    const cut = [...s.matchAll(ESCAPE)].find((m) => m[1] === "c");
    let bytes = [];
    /** Bytes above 7f that stand side by side are one sign in UTF-8. */
    const flush = () => {
      const text = bytes.length ? new TextDecoder().decode(new Uint8Array(bytes)) : "";
      bytes = [];
      return text;
    };
    let text = "";
    let at = 0;
    const src = cut ? s.slice(0, cut.index) : s;
    for (const m of src.matchAll(ESCAPE)) {
      const e = m[1];
      if (m.index > at) text += flush() + src.slice(at, m.index);
      at = m.index + m[0].length;
      const octal = /^[0-7]/.test(e);
      if (octal && forEcho && e[0] !== "0") text += flush() + m[0];
      else if (octal || e[0] === "x") bytes.push(octal ? parseInt(e.replace(/^0(?=.)/, ""), 8) & 255 : parseInt(e.slice(1), 16)); // prettier-ignore
      else text += flush() + (/^[uU]./.test(e) ? String.fromCodePoint(parseInt(e.slice(1), 16)) : (SIGNS[e] ?? (/['"?]/.test(e) && forEcho ? m[0] : e))); // prettier-ignore
    }
    return { text: text + flush() + src.slice(at), stop: !!cut };
  }

  /* ================================================================ numbers with a point
   * As a fraction of whole numbers: what is printed is then the nearest number, and a half goes to the even side. */
  const bits = (/** @type {bigint} */ n) => n.toString(2).length;
  const nearest = (/** @type {bigint} */ above, /** @type {bigint} */ below) => {
    const q = above / below;
    const rest = (above % below) * 2n;
    return rest > below || (rest === below && q % 2n) ? q + 1n : q;
  };
  /** 2.35 as the shell keeps it: in a long double, with 64 bits. */
  function longDouble(text) {
    const [, whole, part, power] = /^(\d*)\.?(\d*)(?:e([-+]?\d+))?$/i.exec(text);
    const ten = Math.max(-5000, Math.min(5000, Number(power || 0) - part.length));
    const above = BigInt(whole + part || "0") * (ten > 0 ? 10n ** BigInt(ten) : 1n);
    const below = ten < 0 ? 10n ** BigInt(-ten) : 1n;
    if (!above) return { above, below };
    const at = (k) => (k >= 0 ? nearest(above << BigInt(k), below) : nearest(above, below << BigInt(-k)));
    let shift = 64 - bits(above) + bits(below);
    let m = at(shift);
    if (bits(m) > 64) m = at(--shift);
    return shift >= 0 ? { above: m, below: 1n << BigInt(shift) } : { above: m << BigInt(-shift), below: 1n };
  }
  /** The same for a number of awk, a double. */
  function double(x) {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, x);
    const raw = view.getBigUint64(0);
    const e = Number((raw >> 52n) & 2047n);
    const part = raw & ((1n << 52n) - 1n);
    const m = e ? part | (1n << 52n) : part;
    const power = (e || 1) - 1075;
    return power >= 0 ? { above: m << BigInt(power), below: 1n } : { above: m, below: 1n << BigInt(-power) };
  }
  /** The number times ten to the power of k. */
  const scaled = ({ above, below }, k) =>
    k >= 0 ? nearest(above * 10n ** BigInt(k), below) : nearest(above, below * 10n ** BigInt(-k));
  const withPoint = (digits, p) => (p ? `${digits.slice(0, -p)}.${digits.slice(-p)}` : digits);
  const fixed = (v, p) => withPoint(String(scaled(v, p)).padStart(p + 1, "0"), p);
  function exponential(v, p) {
    if (!v.above) return { digits: "0".repeat(p + 1), e: 0 };
    let e = String(v.above).length - String(v.below).length;
    if (v.above * 10n ** BigInt(Math.max(-e, 0)) < v.below * 10n ** BigInt(Math.max(e, 0))) e--;
    let digits = String(scaled(v, p - e));
    if (digits.length > p + 1) digits = String(scaled(v, p - ++e));
    return { digits, e };
  }
  const withPower = ({ digits, e }) => {
    const head = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${head}e${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}`;
  };
  /** v in the form of %f, %e or %g. all: %#g, its zeros at the end stay. */
  function floating(v, conv, p, all) {
    if (conv === "f") return fixed(v, p);
    if (conv === "e") return withPower(exponential(v, p));
    const most = p || 1;
    const x = exponential(v, most - 1);
    const small = x.e < -4 || x.e >= most;
    const text = small ? withPower(x) : fixed(v, most - 1 - x.e);
    return all ? text : text.replace(/(\.\d*?)0+(?=e|$)/, "$1").replace(/\.(?=e|$)/, "");
  }

  /* ================================================================ printf */
  const FLOAT = /^(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;
  // %q: a\ b, $'a\nb'
  const quoted = (s) =>
    B.isControl(s) ? B.ansiQuoted(s) : s === "" ? "''" : s.replace(/[\s'"\\|&;()<>!{}*[\]?^$`,]|^[~#]/g, "\\$&");
  /* {out, errs}: what printf prints, and what is wrong with its arguments.
   * notes: warnings. o.awk: numbers stay numbers, and the \ in the format has been read already; o.time(format, seconds): %(…)T */
  function printf(fmt, args, o = {}) {
    let out = "";
    let ai = 0;
    const errs = [];
    const next = () => (ai < args.length ? args[ai++] : undefined);
    let stopped = false; // \c in a %b argument
    const bad = (s) =>
      errs.push(`printf: ${s}: invalid ${/^0\d/.test(s) ? "octal " : /^0x/.test(s) ? "hex " : ""}number`);
    const notes = []; // said as well, but nothing went wrong
    /** A whole number of an argument: 12, 0x1f, 017, 'a (its code). */
    const whole = (raw = "0") => {
      if (typeof raw === "number") return Number.isFinite(raw) ? BigInt(Math.trunc(raw)) : 0n;
      const s = raw.trimStart();
      if (/^['"]/.test(s) && !o.awk) return BigInt(s.codePointAt(1) ?? 0);
      const m = (o.awk ? /^([-+]?)(\d+)/ : /^([-+]?)(0x[0-9a-f]+|\d+)/i).exec(s);
      if (s && (!m || m[0] !== s)) bad(raw);
      if (!m) return 0n;
      const eight = /^0\d/.test(m[2]) && !o.awk;
      if (eight && !/^[0-7]+$/.test(m[2]) && m[0] === s) bad(raw);
      const n = BigInt(eight ? "0o0" + /^[0-7]*/.exec(m[2])[0] : m[2]);
      const v = m[1] === "-" ? -n : n;
      const held = v > 2n ** 63n - 1n ? 2n ** 63n - 1n : v < -(2n ** 63n) ? -(2n ** 63n) : v;
      if (held !== v) notes.push(`printf: warning: ${raw}: Numerical result out of range`);
      return o.awk ? v : held;
    };
    /** A number with a point: {minus, v} or {minus, word: "inf"}. */
    const real = (raw = "0") => {
      if (typeof raw === "number") {
        if (!Number.isFinite(raw)) return { minus: raw < 0, word: Number.isNaN(raw) ? "nan" : "inf" };
        return { minus: raw < 0 || Object.is(raw, -0), v: double(Math.abs(raw)) };
      }
      const s = raw.trimStart();
      if (/^['"]/.test(s) && !o.awk) return { minus: false, v: longDouble(String(s.codePointAt(1) ?? 0)) };
      const minus = s[0] === "-";
      const t = s.replace(/^[-+]/, "");
      if (/^(inf(inity)?|nan)$/i.test(t)) return { minus, word: t.slice(0, 3).toLowerCase() };
      if (/^0x[0-9a-f]+$/i.test(t)) return { minus, v: longDouble(String(BigInt(t))) };
      const m = FLOAT.test(t) ? t : (/^(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i.exec(t) || ["0"])[0];
      if (s && m !== t) bad(raw);
      return { minus, v: o.awk ? double(Number(m)) : longDouble(m) };
    };
    const sign = (minus, flags) => (minus ? "-" : flags.includes("+") ? "+" : flags.includes(" ") ? " " : "");
    const words = (raw = "") => (typeof raw !== "number" ? raw : Number.isInteger(raw) ? String(raw) : printf("%.6g", [raw], o).out); // prettier-ignore
    const once = () => {
      let i = 0;
      while (i < fmt.length) {
        const c = fmt[i];
        if (c === "\\" && !o.awk) {
          const m = /^\\(0[0-7]{0,2}|[0-7]{1,3}|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|.|$)/s.exec(fmt.slice(i, i + 12)); // prettier-ignore
          // bytes that follow each other are read together: \xe3\x81\x82
          const run = /^(\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}))+/.exec(fmt.slice(i));
          const piece = run ? run[0] : m[0];
          out += m[1] && m[1] !== "c" ? escapes(piece).text : m[0]; // a lone \ at the end stays, and so does \c
          i += piece.length;
          continue;
        }
        if (c !== "%") {
          out += c;
          i++;
          continue;
        }
        const time = o.time && /^%([-0]*)(\d+)?(?:\.\d+)?\(([^)]*)\)T/.exec(fmt.slice(i));
        if (time) {
          // %(%F %T)T: a time in seconds; -1 or nothing is now
          const at = next();
          const text = o.time(time[3] || "%X", at === undefined || /^-[12]$/.test(at) ? null : Number(whole(at)));
          out += time[1].includes("-") ? text.padEnd(Number(time[2] || 0)) : text.padStart(Number(time[2] || 0));
          i += time[0].length;
          continue;
        }
        const m = /^%([-+ 0#']*)(\*|\d+)?(?:\.(\*|-?\d*))?(?:hh|h|ll|l|j|z|t|L)?([sdiufFeEgGxXocb%qaA])/.exec(fmt.slice(i)); // prettier-ignore
        if (!m) {
          const odd = /^%[-+ 0#']*(?:\*|\d+)?(?:\.(?:\*|\d*))?(.)?/s.exec(fmt.slice(i));
          errs.push(odd[1] ? `printf: \`${odd[1]}': invalid format character` : `printf: \`${odd[0]}': missing format character`); // prettier-ignore
          stopped = true;
          return;
        }
        i += m[0].length;
        let [, flags, width, prec, conv] = m;
        if (conv === "%") {
          out += "%";
          continue;
        }
        if (width === "*") width = String(whole(next()));
        if (prec === "*") prec = String(whole(next()));
        if (width && width[0] === "-") {
          flags += "-";
          width = width.slice(1);
        }
        if (prec && prec[0] === "-") prec = undefined;
        const raw = next();
        let v;
        switch (conv) {
          case "s":
            v = words(raw);
            if (prec !== undefined) v = v.slice(0, Number(prec));
            break;
          case "q":
            v = quoted(raw ?? "");
            break;
          case "b": {
            const e = escapes(raw ?? "");
            v = e.text;
            stopped = e.stop;
            break;
          }
          case "c":
            v = typeof raw === "number" ? String.fromCodePoint(Math.max(0, Math.min(0x10ffff, Math.trunc(raw)))) : /^[^\x00-\x7f]/.test(raw ?? "") && !o.awk ? "\ufffd" : [...(raw ?? "")][0] || ""; // prettier-ignore
            break;
          case "d":
          case "i":
          case "u": {
            const n = whole(raw);
            const digits = String(conv === "u" ? BigInt.asUintN(64, n) : n).replace("-", "");
            v = (conv === "u" ? "" : sign(n < 0n, flags)) + digits.padStart(Number(prec || 0), "0");
            break;
          }
          case "x":
          case "X":
          case "o": {
            const n = BigInt.asUintN(64, whole(raw));
            v = n.toString(conv === "o" ? 8 : 16).padStart(Number(prec || 0), "0");
            if (conv === "X") v = v.toUpperCase();
            if (flags.includes("#") && n) v = (conv === "o" ? "0" : conv === "x" ? "0x" : "0X") + v;
            break;
          }
          default: {
            const n = real(raw);
            const p = prec === undefined ? 6 : Number(prec);
            v = sign(n.minus, flags) + (n.word || floating(n.v, conv.toLowerCase(), p, flags.includes("#")));
            if (/[EGF]/.test(conv)) v = v.toUpperCase();
          }
        }
        // the shell counts the bytes of a text, not its signs
        const wide = /[sqbc]/.test(conv) && !o.awk ? new TextEncoder().encode(v).length - v.length : 0;
        const W = Number(width || 0) - wide;
        if (v.length < W) {
          const zeros = flags.includes("0") && /[diufFeEgGxXo]/.test(conv) && !/[a-z]{3}$/i.test(v) && !(prec !== undefined && /[diuxXo]/.test(conv)); // prettier-ignore
          const lead = /^([-+ ]?(?:0[xX])?)(.*)$/s.exec(v);
          v = flags.includes("-") ? v.padEnd(W) : zeros ? lead[1] + lead[2].padStart(W - lead[1].length, "0") : v.padStart(W); // prettier-ignore
        }
        out += v;
        if (stopped) return;
      }
    };
    // The format is used again while arguments are left, but only if it takes some: printf '%%d' 5 prints once.
    let used;
    do {
      used = ai;
      once();
    } while (!stopped && ai < args.length && ai > used && !o.awk);
    return { out, errs, notes };
  }
  IG.printfFmt = printf;
  IG.escapes = escapes;

  /* ================================================================ the builtins */
  BUILTINS.echo = (a, io, sh) => {
    let end = "\n";
    let e = sh.opts.xpg_echo;
    let i = 0;
    for (; i < a.length && /^-[neE]+$/.test(a[i]); i++) {
      if (a[i].includes("n")) end = "";
      for (const c of a[i]) if (c === "e" || c === "E") e = c === "e";
    }
    const text = a.slice(i).join(" ");
    const r = e ? escapes(text, true) : { text, stop: false };
    sh.writeTo(io, 1, r.text + (r.stop ? "" : end));
    return 0;
  };
  BUILTINS.printf = (a, io, sh) => {
    const say = (text) => sh.writeTo(io, 2, sh.inWords(text + "\n"));
    let left = null;
    if (a[0] === "-v") {
      left = B.assignment(`${a[1]}=`);
      if (!left) {
        say(`bash: printf: \`${a[1] ?? ""}': not a valid identifier`);
        return 2;
      }
      a = a.slice(2);
    }
    if (a[0] === "--") a = a.slice(1);
    else if (/^-./.test(a[0] || "")) {
      say(`bash: printf: ${a[0].slice(0, 2)}: invalid option`);
      a = [];
    }
    if (!a.length) {
      say("printf: usage: printf [-v var] format [arguments]");
      return 2;
    }
    const time = (f, s) => {
      const at = s === null ? sh.world.now() : s * 1000;
      return IG.strftime(f, at, IG.zoneFor({ host: sh.host, env: sh.envObj() }, at));
    };
    const r = printf(a[0], a.slice(1), { time });
    for (const e of [...r.notes, ...r.errs]) say(`bash: ${e}`);
    if (left) sh.interp.assign({ ...left, value: r.out });
    else sh.writeTo(io, 1, r.out);
    return r.errs.length ? 1 : 0;
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
