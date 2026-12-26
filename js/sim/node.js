/* The library of Node.js for the interpreter of sim/jslang.js: console with util.inspect, process, timers, http, fs,
 * path, os … and the packages that people install most (express, pg, redis, dotenv, axios). IG.Node runs one process. */
(function (IG) {
  "use strict";
  const { VFS } = IG;
  const U = IG.util;
  const { Endless, Exit, META } = IG.js;
  const hide = (o, more) => {
    for (const k of Reflect.ownKeys(more))
      Object.defineProperty(o, k, { value: more[k], enumerable: false, writable: true, configurable: true });
    return o;
  };

  /* ================================================================ bytes */
  const utf8 = (text) => {
    const t = encodeURIComponent(
      String(text).replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd"),
    );
    const out = [];
    for (let i = 0; i < t.length; i++)
      if (t[i] === "%") {
        out.push(parseInt(t.slice(i + 1, i + 3), 16));
        i += 2;
      } else out.push(t.charCodeAt(i));
    return out;
  };
  const fromUtf8 = (bytes) => {
    let out = "";
    for (let i = 0; i < bytes.length;) {
      const b = bytes[i];
      const n = b < 0x80 ? 1 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc2 ? 2 : 0;
      const rest = n ? [...bytes.slice(i + 1, i + n)] : [];
      if (!n || rest.length < n - 1 || rest.some((x) => (x & 0xc0) !== 0x80)) {
        out += "\ufffd";
        i++;
        continue;
      }
      out += String.fromCodePoint(
        n === 1 ? b : rest.reduce((v, x) => (v << 6) | (x & 0x3f), b & (n === 2 ? 0x1f : n === 3 ? 0x0f : 0x07)),
      );
      i += n;
    }
    return out;
  };
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const Buffer = /** @type {any} */ (
    class Buffer extends /** @type {any} */ (Uint8Array) {
      static from(v, how = "utf8") {
        if (typeof v === "string") {
          if (how === "hex") return Buffer.of(...(v.match(/[\da-f]{2}/gi) || []).map((x) => parseInt(x, 16)));
          if (/^(latin1|binary|ascii)$/.test(how)) return Buffer.of(...[...v].map((c) => c.charCodeAt(0) & 255));
          if (!/^base64/.test(how)) return Buffer.of(...utf8(v));
          const bits = [...v.replace(/-/g, "+").replace(/_/g, "/")].map((c) => B64.indexOf(c)).filter((x) => x >= 0);
          const out = [];
          for (let i = 0; i + 1 < bits.length; i += 4) {
            out.push((bits[i] << 2) | (bits[i + 1] >> 4));
            if (bits[i + 2] !== undefined) out.push(((bits[i + 1] & 15) << 4) | (bits[i + 2] >> 2));
            if (bits[i + 3] !== undefined) out.push(((bits[i + 2] & 3) << 6) | bits[i + 3]);
          }
          return Buffer.of(...out);
        }
        if (v === null || v === undefined || typeof v === "number")
          throw Object.assign(
            new TypeError(
              `The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object. Received ${v === null || v === undefined ? v : `type number (${v})`}`,
            ),
            { code: "ERR_INVALID_ARG_TYPE" },
          );
        return Buffer.of(...v);
      }
      static alloc(n, fill = 0) {
        return new /** @type {any} */ (Buffer)(n).fill(fill);
      }
      static concat(list) {
        return Buffer.of(...list.flatMap((b) => [...b]));
      }
      static isBuffer(b) {
        return b instanceof Buffer;
      }
      static byteLength(t) {
        return typeof t === "string" ? utf8(t).length : t.length;
      }
      toString(how = "utf8", from = 0, to = this.length) {
        const b = [.../** @type {any} */ (this)].slice(from, to);
        if (how === "hex") return b.map((x) => x.toString(16).padStart(2, "0")).join("");
        if (/^(latin1|binary|ascii)$/.test(how)) return String.fromCharCode(...b);
        if (!/^base64/.test(how)) return fromUtf8(b);
        let out = "";
        for (let i = 0; i < b.length; i += 3) {
          const v = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0);
          out +=
            B64[v >> 18] +
            B64[(v >> 12) & 63] +
            (i + 1 < b.length ? B64[(v >> 6) & 63] : "=") +
            (i + 2 < b.length ? B64[v & 63] : "=");
        }
        return how === "base64url" ? out.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "") : out;
      }
      toJSON() {
        return { type: "Buffer", data: [.../** @type {any} */ (this)] };
      }
      equals(b) {
        const own = /** @type {any} */ (this);
        return own.length === b.length && own.every((x, i) => x === b[i]);
      }
    }
  );

  IG.js.HEAVY.set(Buffer.alloc, (_, [n]) => Number(n) || 0);

  /* ================================================================ util.inspect, as console.log shows values */
  const IDENT = /^[a-zA-Z_][a-zA-Z_0-9]*$/;
  function quote(t, single = "'") {
    let q = single;
    if (t.includes("'")) q = !t.includes('"') ? '"' : !t.includes("`") && !t.includes("${") ? "`" : "'";
    const names = { "\n": "\\n", "\t": "\\t", "\r": "\\r", "\b": "\\b", "\f": "\\f", "\v": "\\v", "\\": "\\\\" };
    return (
      q +
      [...t]
        .map((c) =>
          names[c]
            ? names[c]
            : c === q && q === "'"
              ? "\\'"
              : c < " " || (c >= "\x7f" && c < "\xa0")
                ? `\\x${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`
                : c,
        )
        .join("") +
      q
    );
  }
  /** Long lists of short things stand in columns. */
  function columns(ctx, output, value) {
    const more = value && output.length > 100 ? 1 : 0;
    const n = output.length - more;
    const len = output.slice(0, n).map((x) => x.length);
    const total = len.reduce((a, b) => a + b + 2, 0);
    const max = Math.max(...len) + 2;
    if (!(max * 3 + ctx.indent < ctx.width && (total / max > 5 || max - 2 <= 6))) return output;
    const bias = Math.sqrt(max - total / output.length);
    const biased = Math.max(max - 3 - bias, 1);
    const cols = Math.min(
      Math.round(Math.sqrt(2.5 * biased * n) / biased),
      Math.floor((ctx.width - ctx.indent) / max),
      12,
      15,
    );
    if (cols <= 1) return output;
    const widths = Array.from({ length: cols }, (_, i) => Math.max(...len.filter((x, j) => j % cols === i), 0) + 2);
    const left = value && !value.every((v) => typeof v === "number" || typeof v === "bigint");
    const out = [];
    for (let i = 0; i < n; i += cols) {
      const row = output.slice(i, Math.min(i + cols, n));
      out.push(
        row
          .map((x, j) =>
            j === row.length - 1
              ? left
                ? x
                : x.padStart(widths[j] - 2)
              : left
                ? `${x}, `.padEnd(widths[j])
                : `${x}, `.padStart(widths[j]),
          )
          .join(""),
      );
    }
    return more ? out.concat(output[n]) : out;
  }
  function inspect(v, o = {}) {
    const ctx = {
      depth: o.depth === null ? Infinity : o.depth === undefined ? 2 : o.depth,
      width: o.breakLength || 80,
      compact: o.compact === undefined ? 3 : o.compact,
      sorted: o.sorted,
      hidden: o.hidden || o.showHidden,
      indent: 0,
      seen: [],
      deepest: 0,
      circular: new Map(),
      Promise: o.Promise,
    };
    return show(ctx, v, 0, true);
  }
  function show(ctx, v, level, top) {
    switch (typeof v) {
      case "string": {
        if (v.length > 16 && v.length > ctx.width - ctx.indent - 4 && v.includes("\n"))
          return v
            .split(/(?<=\n)/)
            .map((x) => quote(x))
            .join(` +\n${" ".repeat(ctx.indent + 2)}`);
        return quote(v);
      }
      case "number":
        return Object.is(v, -0) ? "-0" : String(v);
      case "bigint":
        return `${v}n`;
      case "symbol":
        return v.toString();
      case "object":
        if (v === null) return "null";
        break;
      case "function":
        break;
      default:
        return String(v);
    }
    if (ctx.seen.includes(v)) {
      if (!ctx.circular.has(v)) ctx.circular.set(v, ctx.circular.size + 1);
      return `[Circular *${ctx.circular.get(v)}]`;
    }
    if (typeof v[Symbol.for("nodejs.util.inspect.custom")] === "function")
      return String(v[Symbol.for("nodejs.util.inspect.custom")](ctx.depth - level, {}, inspect));
    void top;
    return raw(ctx, v, level);
  }
  const className = (v) => {
    for (let p = Object.getPrototypeOf(v); p; p = Object.getPrototypeOf(p)) {
      const c = Object.getOwnPropertyDescriptor(p, "constructor");
      if (c && typeof c.value === "function" && c.value.name) return c.value.name;
    }
    return null;
  };
  function raw(ctx, v, level) {
    const name = className(v);
    let keys = /** @type {any[]} */ (Object.keys(v)).concat(
      Object.getOwnPropertySymbols(v).filter((k) => Object.prototype.propertyIsEnumerable.call(v, k)),
    );
    if (ctx.sorted) keys.sort();
    let braces = ["{", "}"];
    let base = "";
    let items = null; // () => the texts of what a collection holds
    let list = false;
    const sub = (x) => show(ctx, x, level + 1);
    const tag = (or) => (name === null ? `[${or}: null prototype] ` : name === or ? "" : `${name} `);
    if (Array.isArray(v)) {
      keys = keys.filter((k) => typeof k === "symbol" || !/^\d+$/.test(k));
      braces = [`${name === "Array" ? "" : `${name || "[Array: null prototype]"}(${v.length}) `}[`, "]"];
      if (!v.length && !keys.length) return `${braces[0]}]`;
      list = true;
      items = () => {
        const out = [];
        let i = 0;
        for (; i < v.length && out.length < 100; i++) {
          if (i in v) {
            out.push(sub(v[i]));
            continue;
          }
          const from = i;
          while (i + 1 < v.length && !(i + 1 in v)) i++;
          out.push(`<${i - from + 1} empty item${i > from ? "s" : ""}>`);
        }
        if (i < v.length) out.push(`... ${v.length - i} more item${v.length - i > 1 ? "s" : ""}`);
        return out;
      };
    } else if (v instanceof Buffer) {
      const b = [...v.slice(0, 50)].map((x) => x.toString(16).padStart(2, "0")).join(" ");
      return `<Buffer${b ? " " + b : ""}${v.length > 50 ? ` ... ${v.length - 50} more byte${v.length > 51 ? "s" : ""}` : ""}>`;
    } else if (v instanceof Set || v instanceof Map) {
      const isMap = v instanceof Map;
      braces = [`${name}(${v.size}) {`, "}"];
      if (!v.size && !keys.length) return `${braces[0]}}`;
      items = () => (isMap ? [...v].map(([k, x]) => `${sub(k)} => ${sub(x)}`) : [...v].map(sub));
    } else if (ArrayBuffer.isView(v)) {
      keys = keys.filter((k) => !/^\d+$/.test(String(k)));
      const bytes = /** @type {any} */ (v);
      braces = [`${name}(${bytes.length}) [`, "]"];
      list = true;
      items = () => [...bytes].map(sub);
    } else if (typeof v === "function") {
      const meta = META.get(v);
      if (meta && meta.cls) {
        const up = Object.getPrototypeOf(v);
        base = `[class ${v.name || "(anonymous)"}${up && up.name ? ` extends ${up.name}` : ""}]`;
      } else {
        const n = meta && meta.n;
        const kind = `${n && n.async ? "Async" : ""}${n && n.gen ? "Generator" : ""}Function`;
        base = `[${kind}${v.name ? `: ${v.name}` : " (anonymous)"}]`;
      }
      keys = keys.filter((k) => k !== "prototype");
      if (!keys.length) return base;
    } else if (v instanceof RegExp || v instanceof Date) {
      base = v instanceof RegExp ? String(v) : Number.isNaN(v.getTime()) ? "Invalid Date" : v.toISOString();
      if (!keys.length) return base;
    } else if (v instanceof Error) {
      base = errorText(ctx, v, level);
      keys = keys.filter((k) => !/^(name|message|stack)$/.test(String(k)) || !base.includes(String(v[k])));
      const { cause } = Object.getOwnPropertyDescriptors(v);
      if (cause && !cause.enumerable) keys.unshift("[cause]");
      if (!keys.length) return base;
    } else if (ctx.Promise && v instanceof ctx.Promise) {
      braces = ["Promise {", "}"];
      items = () => [
        v.state === "pending" ? "<pending>" : v.state === "rejected" ? `<rejected> ${sub(v.value)}` : sub(v.value),
      ];
    } else if (v instanceof Number || v instanceof String || v instanceof Boolean) {
      base = `[${name}: ${show(ctx, v.valueOf(), level)}]`;
      keys = keys.filter((k) => !/^\d+$/.test(String(k)));
      if (!keys.length) return base;
    } else if (v instanceof WeakMap || v instanceof WeakSet) return `${name} { <items unknown> }`;
    else {
      const what = v[Symbol.toStringTag];
      braces[0] = `${tag("Object")}${typeof what === "string" && what && what !== name ? `[${what}] ` : ""}{`;
      if (!keys.length) return `${braces[0]}}`;
    }
    if (level > ctx.depth) return Array.isArray(v) ? "[Array]" : `[${name || "Object: null prototype"}]`;
    ctx.seen.push(v);
    ctx.deepest = level;
    ctx.indent += 2;
    let output = items ? items() : [];
    ctx.indent -= 2;
    if (ctx.hidden && Array.isArray(v)) output.push(`[length]: ${v.length}`);
    for (const k of keys) {
      const own = k === "[cause]" ? { value: v.cause } : Object.getOwnPropertyDescriptor(v, k);
      let text;
      if (own.get) text = own.set ? "[Getter/Setter]" : "[Getter]";
      else if (own.set) text = "[Setter]";
      else {
        ctx.indent += list ? 2 : 2;
        text = show(ctx, own.value, level + 1);
        ctx.indent -= 2;
      }
      const label = typeof k === "symbol" ? `[${String(k)}]` : k === "[cause]" || IDENT.test(k) ? k : quote(k);
      output.push(`${label}: ${text}`);
    }
    ctx.seen.pop();
    const mark = ctx.circular.get(v);
    if (mark) {
      if (base) base = `<ref *${mark}> ${base}`;
      else braces[0] = `<ref *${mark}> ${braces[0]}`;
    }
    const n = output.length;
    if (list && n > 6) output = columns(ctx, output, v);
    if (ctx.deepest - level < ctx.compact && n === output.length) {
      const start = output.length + ctx.indent + braces[0].length + base.length + 10;
      const size = output.reduce((a, x) => a + x.length, output.length + start);
      if (size <= ctx.width && !base.includes("\n") && !output.some((x) => x.includes("\n")))
        return `${base ? `${base} ` : ""}${braces[0]} ${output.join(", ")} ${braces[1]}`;
    }
    const pad = `\n${" ".repeat(ctx.indent)}`;
    return `${base ? `${base} ` : ""}${braces[0]}${pad}  ${output.join(`,${pad}  `)}${pad}${braces[1]}`;
  }
  function errorText(ctx, e, level) {
    const stack = typeof e.stack === "string" && e.stack ? e.stack : `${e.name}${e.message ? `: ${e.message}` : ""}`;
    const text = /\n {4}at /.test(stack) ? stack : `[${stack}]`;
    void level;
    return ctx.indent ? text.replace(/\n/g, `\n${" ".repeat(ctx.indent)}`) : text;
  }
  /** What console.log makes of its arguments. */
  function format(args, o) {
    const [first, ...rest] = args;
    const plain = (v) => (typeof v === "string" ? v : inspect(v, o));
    if (typeof first !== "string" || !rest.length) return args.map(plain).join(" ");
    let n = 0;
    const text = first.replace(/%([sdifjoOc%])/g, (m, c) => {
      if (c === "%") return "%";
      if (n >= rest.length) return m;
      const v = rest[n++];
      switch (c) {
        case "s":
          return typeof v === "string"
            ? v
            : typeof v === "bigint"
              ? `${v}n`
              : v && typeof v === "object" && !(v instanceof Error)
                ? inspect(v, { depth: 0, Promise: o && o.Promise })
                : String(v);
        case "d":
          return typeof v === "bigint" ? `${v}n` : typeof v === "object" ? "NaN" : String(Number(v));
        case "i":
          return typeof v === "bigint" ? `${v}n` : typeof v === "object" ? "NaN" : String(parseInt(v));
        case "f":
          return String(parseFloat(v));
        case "j":
          return JSON.stringify(v);
        case "c":
          return "";
        default:
          return inspect(v, Object.assign({}, o, c === "o" ? { depth: 4, hidden: true } : {}));
      }
    });
    return [text].concat(rest.slice(n).map(plain)).join(" ");
  }

  /* ================================================================ events */
  function EventEmitter() {}
  Object.assign(
    EventEmitter.prototype,
    /** @type {any} */ ({
      /** @this {any} */
      on(name, f) {
        if (!this.heard) hide(this, { heard: {} });
        (this.heard[name] = this.heard[name] || []).push(f);
        if (this.onListen) this.onListen(name);
        return this;
      },
      /** @this {any} */
      once(name, f) {
        const g = (...a) => {
          this.off(name, g);
          return f.apply(this, a);
        };
        g.of = f;
        return this.on(name, g);
      },
      /** @this {any} */
      off(name, f) {
        if (this.heard && this.heard[name]) this.heard[name] = this.heard[name].filter((x) => x !== f && x.of !== f);
        return this;
      },
      /** @this {any} */
      emit(name, ...args) {
        const list = ((this.heard || {})[name] || []).slice();
        if (!list.length && name === "error")
          throw args[0] instanceof Error ? args[0] : new Error(`Unhandled error. (${inspect(args[0])})`);
        for (const f of list) f.apply(this, args);
        return list.length > 0;
      },
      /** @this {any} */
      listenerCount(name) {
        return ((this.heard || {})[name] || []).length;
      },
      /** @this {any} */
      listeners(name) {
        return ((this.heard || {})[name] || []).slice();
      },
      /** @this {any} */
      removeAllListeners(name) {
        if (name && this.heard) delete this.heard[name];
        else hide(this, { heard: {} });
        return this;
      },
      setMaxListeners() {
        return this;
      },
    }),
  );
  EventEmitter.prototype.addListener = EventEmitter.prototype.on;
  EventEmitter.prototype.prependListener = EventEmitter.prototype.on;
  EventEmitter.prototype.removeListener = EventEmitter.prototype.off;
  for (const k of Object.keys(EventEmitter.prototype))
    Object.defineProperty(EventEmitter.prototype, k, { enumerable: false });
  EventEmitter.EventEmitter = EventEmitter;
  EventEmitter.defaultMaxListeners = 10;

  /* ================================================================ JSON, with the messages of V8 */
  function jsonError(text, more) {
    let i = 0;
    const place = () =>
      ` in JSON at position ${i}${more ? ` (line ${text.slice(0, i).split("\n").length} column ${i - text.lastIndexOf("\n", i - 1)})` : ""}`;
    const bad = (what) => {
      const c = text[i];
      const around =
        text.length <= 40
          ? `"${text}"`
          : `${i > 10 ? "..." : ""}"${text.slice(Math.max(0, i - 10), i + 10)}"${i + 10 < text.length ? "..." : ""}`;
      throw {
        at: i,
        text: what
          ? what + place()
          : c === undefined
            ? "Unexpected end of JSON input"
            : `Unexpected token '${c}', ${around} is not valid JSON`,
      };
    };
    const space = () => {
      while (/[ \t\r\n]/.test(text[i] || "")) i++;
    };
    const string = () => {
      i++;
      while (text[i] !== '"') {
        if (text[i] === undefined) bad("Unterminated string");
        if (text[i] < " ") bad("Bad control character in string literal");
        if (text[i] === "\\" && !/["\\/bfnrtu]/.test(text[i + 1] || "")) {
          i++;
          bad("Bad escaped character");
        }
        i += text[i] === "\\" ? 2 : 1;
      }
      i++;
    };
    const value = () => {
      space();
      const c = text[i];
      if (c === "{" || c === "[") {
        i++;
        const end = c === "{" ? "}" : "]";
        space();
        if (text[i] === end) return void i++;
        for (let first = true; ; first = false) {
          space();
          if (c === "{") {
            if (text[i] !== '"') bad(first ? "Expected property name or '}'" : "Expected double-quoted property name");
            string();
            space();
            if (text[i] !== ":") bad("Expected ':' after property name");
            i++;
          }
          value();
          space();
          if (text[i] === end) return void i++;
          if (text[i] !== ",")
            bad(c === "{" ? "Expected ',' or '}' after property value" : "Expected ',' or ']' after array element");
          i++;
        }
      }
      if (c === '"') return string();
      if (/[-\d]/.test(c || "")) {
        const m = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
        m.lastIndex = i;
        const r = m.exec(text);
        if (!r) bad("No number after minus sign");
        return void (i += r[0].length);
      }
      for (const w of ["true", "false", "null"])
        if (c === w[0]) {
          for (const x of w) {
            if (text[i] !== x) bad();
            i++;
          }
          return undefined;
        }
      return bad();
    };
    try {
      value();
      space();
      if (i < text.length) bad("Unexpected non-whitespace character after JSON".replace(" JSON", "\u0000"));
    } catch (e) {
      if (e.at === undefined) throw e;
      return Object.assign(e, { text: e.text.replace("\u0000 in JSON", " JSON") });
    }
    return { at: 0, text: "Unexpected end of JSON input" };
  }
  const parseJson = (t, f, more) => {
    try {
      return JSON.parse(t, f);
    } catch {
      const { at, text } =
        t === undefined ? { at: 0, text: '"undefined" is not valid JSON' } : jsonError(String(t), more);
      throw hide(new SyntaxError(text), { json: { text: String(t), at } });
    }
  };

  /* ================================================================ addresses */
  class URLSearchParams {
    constructor(/** @type {any} */ init = "") {
      const list =
        typeof init === "string"
          ? [...IG.util.query(init.replace(/^\?/, ""))]
          : init[Symbol.iterator]
            ? [...init].map(([k, v]) => [String(k), String(v)])
            : Object.entries(init).map(([k, v]) => [k, String(v)]);
      hide(this, { list });
    }
    get(k) {
      const e = this.list.find(([n]) => n === k);
      return e ? e[1] : null;
    }
    getAll(k) {
      return this.list.filter(([n]) => n === k).map((e) => e[1]);
    }
    has(k) {
      return this.list.some(([n]) => n === k);
    }
    set(k, v) {
      const e = this.list.find(([n]) => n === k);
      if (e) e[1] = String(v);
      else this.append(k, v);
    }
    append(k, v) {
      this.list.push([k, String(v)]);
    }
    delete(k) {
      this.list = this.list.filter(([n]) => n !== k);
    }
    forEach(f) {
      this.list.forEach(([k, v]) => f(v, k, this));
    }
    entries() {
      return this.list[Symbol.iterator]();
    }
    keys() {
      return this.list.map((e) => e[0])[Symbol.iterator]();
    }
    values() {
      return this.list.map((e) => e[1])[Symbol.iterator]();
    }
    [Symbol.iterator]() {
      return this.entries();
    }
    toString() {
      const code = (t) =>
        encodeURIComponent(t)
          .replace(/%20/g, "+")
          .replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      return this.list.map(([k, v]) => `${code(k)}=${code(v)}`).join("&");
    }
  }
  const URL = /** @type {any} */ (
    class URL {
      constructor(text, base) {
        let t = String(text);
        if (!/^[a-z][a-z\d+.-]*:/i.test(t) && base !== undefined) {
          const b = new URL(base);
          t = t.startsWith("/") ? `${b.origin}${t}` : `${b.origin}${VFS.norm(t, VFS.parent(b.pathname))}`;
        }
        const m =
          /^([a-z][a-z\d+.-]*:)\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/?#]*)(?::(\d+))?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(
            t,
          );
        if (!m) throw Object.assign(new TypeError("Invalid URL"), { code: "ERR_INVALID_URL", input: t });
        const usual = { "http:": "80", "https:": "443" }[m[1].toLowerCase()];
        this.protocol = m[1].toLowerCase();
        this.username = m[2] || "";
        this.password = m[3] || "";
        this.hostname = m[4].toLowerCase();
        this.port = m[5] && m[5] !== usual ? m[5] : "";
        this.pathname = m[6] || (usual ? "/" : "");
        this.search = m[7] || "";
        this.hash = m[8] || "";
        this.searchParams = new URLSearchParams(this.search);
      }
      get host() {
        return this.hostname + (this.port ? `:${this.port}` : "");
      }
      get origin() {
        return `${this.protocol}//${this.host}`;
      }
      get href() {
        const q = this.searchParams.toString();
        const login = this.username ? `${this.username}${this.password ? `:${this.password}` : ""}@` : "";
        return `${this.protocol}//${login}${this.host}${this.pathname}${q ? `?${q}` : ""}${this.hash}`;
      }
      toString() {
        return this.href;
      }
      toJSON() {
        return this.href;
      }
    }
  );

  const STATUS = Object.fromEntries(
    "200 OK|201 Created|202 Accepted|204 No Content|206 Partial Content|301 Moved Permanently|302 Found|303 See Other|304 Not Modified|307 Temporary Redirect|308 Permanent Redirect|400 Bad Request|401 Unauthorized|403 Forbidden|404 Not Found|405 Method Not Allowed|406 Not Acceptable|408 Request Timeout|409 Conflict|410 Gone|413 Payload Too Large|415 Unsupported Media Type|418 I'm a Teapot|422 Unprocessable Entity|429 Too Many Requests|500 Internal Server Error|501 Not Implemented|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout"
      .split("|")
      .map((x) => [x.slice(0, 3), x.slice(4)]),
  );
  const BUILTIN = new Set(
    "assert async_hooks buffer child_process cluster console constants crypto dgram dns domain events fs fs/promises http http2 https inspector module net os path perf_hooks process punycode querystring readline readline/promises repl stream stream/promises string_decoder timers timers/promises tls tty url util v8 vm worker_threads zlib test".split(
      " ",
    ),
  );
  // the frames below the program's own, as Node.js 20 prints them
  const MAIN = [
    "Module._compile (node:internal/modules/cjs/loader:1469:14)",
    "Module._extensions..js (node:internal/modules/cjs/loader:1548:10)",
    "Module.load (node:internal/modules/cjs/loader:1288:32)",
    "Module._load (node:internal/modules/cjs/loader:1104:12)",
    "Function.executeUserEntryPoint [as runMain] (node:internal/modules/run_main:174:12)",
    "node:internal/main/run_main_module:28:49",
  ];
  const LOAD = [
    "Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)",
    "Module._load (node:internal/modules/cjs/loader:1051:27)",
    "Module.require (node:internal/modules/cjs/loader:1311:19)",
    "require (node:internal/modules/helpers:179:18)",
  ];
  const ON_REQUEST = [
    "Server.emit (node:events:518:28)",
    "parserOnIncoming (node:_http_server:1151:12)",
    "HTTPParser.parserOnHeadersComplete (node:_http_common:119:17)",
  ];
  const TIMER = ["listOnTimeout (node:internal/timers:581:17)", "process.processTimers (node:internal/timers:519:7)"];

  /* ================================================================ one process of Node.js */
  class Node {
    /* o: {sh, host, env, argv, cwd(), version, pid, tty, out, err, sleep, now, rounds, exec(command, options)} */
    constructor(o) {
      this.o = o;
      this.servers = [];
      this.timers = [];
      this.seq = 0;
      this.files = {};
      this.modules = {};
      this.started = o.now();
      this.held = 0; // connections that keep the program alive
      this.idle = false;
      this.major = Number(o.version.split(".")[0]);
      this.realm = new IG.js.Realm({ load: (name, file, at, esm) => this.load(name, file, at, esm) });
      // the memory in use when something big is made; 40 MB: Node.js itself
      this.realm.full = (bytes) => {
        if (bytes + 40e6 > (o.room || Infinity)) {
          this.killed = true;
          if (o.full) o.full();
          throw new Exit(137);
        }
        if (bytes <= 4e8) return;
        o.err(
          "\n<--- Last few GCs --->\n\n\n<--- JS stacktrace --->\n\nFATAL ERROR: invalid table size Allocation failed - JavaScript heap out of memory\n",
        );
        throw new Exit(134);
      };
      this.realm.globals = this.globals();
    }
    /* -------- the end of a program */
    /** Prints an error that nobody has caught, as Node.js does. */
    crash(/** @type {any} */ e, promise = false) {
      const { realm } = this;
      const version = `\n\nNode.js v${this.o.version}\n`;
      const line = (f, n = 1) => {
        const src = f.file.src.split("\n");
        const [row, col] = realm.place(f);
        return `${f.file.name}:${row}\n${src[row - 1] || ""}\n${n ? " ".repeat(Math.max(0, col - 1)) : ""}${"^".repeat(n)}\n`;
      };
      if (promise && !(e instanceof Error))
        return void this.o.err(
          `node:internal/process/promises:394\n      triggerUncaughtException(err, true /* fromPromise */);\n      ^\n\n[UnhandledPromiseRejection: This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason "${typeof e === "object" ? "#<Object>" : String(e)}".] {\n  code: 'ERR_UNHANDLED_REJECTION'\n}${version}`,
        );
      const { place } = e instanceof Error ? /** @type {any} */ (e) : {};
      if (place) {
        const at = { file: place.file, at: place.at };
        const text = `${e.name}: ${e.message}${[
          "wrapSafe (node:internal/modules/cjs/loader:1378:20)",
          "Module._compile (node:internal/modules/cjs/loader:1428:27)",
        ]
          .concat(MAIN.slice(1))
          .map((l) => `\n    at ${l}`)
          .join("")}`;
        return void this.o.err(`${line(at, place.n)}\n${text}${version}`);
      }
      const from = promise ? realm.born.get(e) : realm.thrown;
      const cut = (x) => {
        const row = x.text.slice(0, x.at).split("\n");
        return `<anonymous_script>:${row.length}\n${x.text.split("\n")[row.length - 1]}\n${" ".repeat(row.pop().length)}${x.at < x.text.length ? "^" : ""}\n`;
      };
      const head = !e ? "" : e.head ? e.head : e.json ? cut(e.json) : from && from.file ? line(from) : "";
      if (!(e instanceof Error))
        return void this.o.err(
          `\n${head}${typeof e === "string" ? e : inspect(e)}\n(Use \`node --trace-uncaught ...\` to show where the exception was thrown)${version}`,
        );
      this.o.err(`${head}\n${inspect(e, { Promise: realm.Promise })}${version}`);
    }
    /** Runs `go` and what follows from it. Returns {code}, {serving: true} or {endless: true}. */
    run(go) {
      const { realm } = this;
      try {
        try {
          if (go) go();
        } catch (e) {
          this.caught(e);
        }
        return this.loop();
      } catch (e) {
        if (e instanceof Exit) return { code: e.code };
        if (e instanceof Endless) return { endless: true };
        if (e instanceof IG.js.Bad) {
          const f = realm.file || this.main;
          this.crash(Object.assign(new SyntaxError(e.message), { place: { file: f, at: e.at, n: e.n } }));
          return { code: 1 };
        }
        throw e;
      }
    }
    /** An error that came through to the top. */
    caught(e, promise) {
      if (e instanceof Exit || e instanceof Endless || e instanceof IG.js.Bad) throw e;
      // errors of the simulator itself must not look like errors of the program
      this.realm.frames = [];
      const name =
        promise && this.process.listenerCount("unhandledRejection") ? "unhandledRejection" : "uncaughtException";
      if (this.process.listenerCount(name)) return void this.process.emit(name, e, promise || "uncaughtException");
      this.crash(e, promise);
      throw new Exit(1);
    }
    exit(code) {
      const { process } = this;
      const out = code === undefined || code === null ? process.exitCode || 0 : Number(code) || 0;
      if (!this.gone) {
        this.gone = true;
        process.emit("exit", out);
      }
      throw new Exit(out);
    }
    /** A call from the event loop, below frames of Node.js itself. */
    call(f, self, args, node = [], role = "") {
      const { realm } = this;
      realm.frames = node.length ? [{ node }] : [];
      realm.role = role;
      try {
        return f.apply(self, args);
      } catch (e) {
        return this.caught(e);
      } finally {
        realm.frames = [];
        realm.role = "";
      }
    }
    settle() {
      const { realm } = this;
      for (;;) {
        try {
          realm.frames = [];
          realm.drain();
        } catch (e) {
          this.caught(e);
          continue;
        }
        const lost = realm.lost.filter((p) => !p.seen);
        realm.lost = [];
        if (!lost.length) return;
        for (const p of lost) {
          p.seen = true;
          this.caught(p.value, p);
        }
      }
    }
    /** The event loop. until(): stops as soon as it is true. */
    loop(until) {
      const { o } = this;
      const limit = until ? 200 : o.rounds;
      let turns = 0;
      const from = o.now();
      for (;;) {
        this.settle();
        if (until && until()) return { code: 0 };
        this.timers = this.timers.filter((t) => !t.gone);
        const next = this.timers
          .filter((t) => t.ref || until)
          .sort((a, b) => a.due - b.due || Number(!!a.now) - Number(!!b.now) || a.id - b.id)[0];
        const serving = this.servers.length > 0 || this.held > 0;
        if (!next) {
          if (serving || until) return { serving };
          return { code: this.end() };
        }
        const wait = next.due - o.now();
        // a server goes on in the background: only what comes soon belongs to its start
        if (serving && !until && (next.every || next.due - from > 10e3)) return { serving };
        if (next.every && ++turns > limit) return { endless: true };
        if (wait > 0) o.sleep(wait);
        this.fire(next);
      }
    }
    fire(t) {
      if (t.every) t.due += t.every;
      else t.gone = true;
      this.call(t.f, t.me, t.args, TIMER, t.now ? "Immediate.<anonymous>" : "Timeout._onTimeout");
    }
    /** The timers of a server that are due by now. */
    late() {
      for (let i = 0; i < 100; i++) {
        const t = this.timers.filter((x) => !x.gone && x.due <= this.o.now()).sort((a, b) => a.due - b.due)[0];
        if (!t) return;
        this.fire(t);
        this.settle();
      }
    }
    end() {
      const { process } = this;
      if (this.typed) return 0;
      if (!this.gone) {
        process.emit("beforeExit", process.exitCode || 0);
        this.gone = true;
        process.emit("exit", process.exitCode || 0);
      }
      return Number(process.exitCode) || 0;
    }
    /* -------- files and modules */
    file(name, module) {
      const v = this.o.host.vfs;
      return (
        this.files[name] ||
        (this.files[name] = {
          name,
          src: v.read(name) || "",
          module: module === undefined ? this.isModule(name) : module,
          exports: {},
          out: {},
          meta: { url: `file://${name}`, dirname: VFS.parent(name), filename: name },
        })
      );
    }
    isModule(name) {
      if (/\.mjs$/.test(name)) return true;
      if (/\.cjs$/.test(name)) return false;
      for (let d = VFS.parent(name); ; d = VFS.parent(d)) {
        const t = this.o.host.vfs.read(d === "/" ? "/package.json" : `${d}/package.json`);
        if (t) {
          let type;
          try {
            ({ type } = JSON.parse(t));
          } catch {
            /* a broken package.json: CommonJS */
          }
          if (type) return type === "module";
          break;
        }
        if (d === "/") break;
      }
      return this.looks(name);
    }
    /** Since 22.7 a file that imports or exports is a module by itself. */
    looks(name) {
      return (
        this.major >= 22 &&
        /\.js$/.test(name) &&
        /^(import\s*[\w{*"']|export\s)/m.test(this.o.host.vfs.read(name) || "")
      );
    }
    /** Runs a file of the program: returns its module.exports. */
    start(file) {
      const { realm } = this;
      const { host } = this.o;
      if (/\.json$/.test(file.name)) {
        try {
          return (file.exports = parseJson(file.src));
        } catch (e) {
          e.message = `${file.name}: ${e.message}`;
          throw e;
        }
      }
      const scope = new IG.js.Scope(realm.global);
      file.scope = scope;
      const module = {
        exports: file.exports,
        filename: file.name,
        id: file === this.main ? "." : file.name,
        loaded: false,
      };
      file.mod = module;
      if (!file.module) {
        const require = Object.assign((name) => this.load(name, file), {
          resolve: (name) => this.find(name, file).path || name,
          main: this.main && this.main.mod,
          cache: {},
        });
        for (const [k, v] of Object.entries({
          module,
          exports: module.exports,
          require,
          __filename: file.name,
          __dirname: VFS.parent(file.name),
        }))
          scope.let(k, v);
      }
      if (/\.ts$/.test(file.name))
        throw Object.assign(new TypeError(`Unknown file extension ".ts" for ${file.name}`), {
          code: "ERR_UNKNOWN_FILE_EXTENSION",
        });
      void host;
      const r = realm.file1(file, scope, module.exports);
      file.done = true;
      if (file.module) return r;
      return module.exports;
    }
    /** Where a name leads: {builtin} | {pkg, path} | {path} | {}. */
    find(name, from) {
      const v = this.o.host.vfs;
      const bare = name.replace(/^node:/, "");
      if (name.startsWith("node:") || BUILTIN.has(bare)) return BUILTIN.has(bare) ? { builtin: bare } : {};
      const dir = from ? VFS.parent(from.name) : this.o.cwd();
      const at = (p) => {
        for (const x of [p, `${p}.js`, `${p}.json`, `${p}.cjs`, `${p}.mjs`]) if (v.isFile(x)) return x;
        if (v.isDir(p)) {
          let main = "index.js";
          try {
            main = JSON.parse(v.read(`${p}/package.json`) || "{}").main || main;
          } catch {
            /* a broken package.json: index.js */
          }
          for (const x of [
            VFS.norm(main, p),
            VFS.norm(`${main}.js`, p),
            VFS.norm(`${main}/index.js`, p),
            `${p}/index.js`,
          ])
            if (v.isFile(x)) return x;
        }
        return null;
      };
      if (/^\.{0,2}\//.test(name) || name === "." || name === "..") {
        const path = at(VFS.norm(name, dir));
        return path ? { path } : {};
      }
      const pkg = name.startsWith("@") ? name.split("/").slice(0, 2).join("/") : name.split("/")[0];
      for (let d = dir; ; d = VFS.parent(d)) {
        const p = `${d === "/" ? "" : d}/node_modules/${pkg}`;
        if (v.isDir(p)) return { pkg, name, path: at(`${d === "/" ? "" : d}/node_modules/${name}`) || p };
        if (d === "/") return {};
      }
    }
    load(name, from, at, esm) {
      const { realm } = this;
      if (typeof name !== "string")
        throw Object.assign(new TypeError(`The "id" argument must be of type string. Received ${inspect(name)}`), {
          code: "ERR_INVALID_ARG_TYPE",
        });
      const hit = this.find(name, from);
      let main;
      if (hit.builtin) main = this.builtin(hit.builtin);
      else if (hit.pkg && this.library(hit.name)) main = this.library(hit.name);
      else if (hit.path && this.o.host.vfs.isFile(hit.path) && this.o.host.vfs.read(hit.path) !== STUB) {
        const file = this.file(hit.path);
        if (!file.mod && !/\.json$/.test(file.name)) {
          if (file.module && !esm)
            throw Object.assign(
              new Error(
                `require() of ES Module ${file.name} from ${from.name} not supported.\nInstead change the require of ${VFS.base(file.name)} in ${from.name} to a dynamic import() which is available in all CommonJS modules.`,
              ),
              { code: "ERR_REQUIRE_ESM" },
            );
          this.start(file);
          if (file.module) this.settle();
        } else if (/\.json$/.test(file.name) && !file.done) {
          this.start(file);
          file.done = true;
        }
        if (file.module) return { main: file.out.default, all: file.out };
        main = file.mod ? file.mod.exports : file.exports;
      } else if (hit.pkg) {
        this.o.err(
          IG.t("ℹ このシミュレータの npm で動かせるのは、よく使われるパッケージだけです（{0} は動かせません）。\n", {
            0: hit.pkg,
          }),
        );
        main = {};
      } else {
        const dir = /^\.{0,2}\//.test(name);
        const file = esm
          ? dir
            ? `Cannot find module '${VFS.norm(name, VFS.parent(from.name))}' imported from ${from.name}`
            : `Cannot find package '${name}' imported from ${from.name}`
          : `Cannot find module '${name}'`;
        const e = new Error(file);
        if (esm) {
          Object.assign(e, { code: "ERR_MODULE_NOT_FOUND" });
          hide(e, {
            head: "node:internal/modules/esm/resolve:839\n  throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);\n        ^\n",
          });
          realm.frames = [
            {
              node: [
                "packageResolve (node:internal/modules/esm/resolve:839:9)",
                "moduleResolve (node:internal/modules/esm/resolve:908:18)",
                "defaultResolve (node:internal/modules/esm/resolve:1038:11)",
                "ModuleLoader.defaultResolve (node:internal/modules/esm/loader:557:12)",
              ],
            },
          ];
          throw realm.mark(e);
        }
        const stack = [];
        for (const f of Object.values(this.files))
          if (f.mod && !/\.json$/.test(f.name) && !f.done) stack.unshift(f.name);
        hide(e, {
          trail: `\nRequire stack:\n${stack.map((x) => `- ${x}`).join("\n")}`,
          head: "node:internal/modules/cjs/loader:1228\n  throw err;\n  ^\n",
        });
        Object.assign(e, { code: "MODULE_NOT_FOUND", requireStack: stack });
        realm.frames.push({ node: LOAD });
        try {
          throw realm.mark(e);
        } finally {
          realm.frames.pop();
        }
      }
      return esm
        ? {
            main,
            all: Object.assign(
              { default: main },
              main && typeof main === "object" ? main : typeof main === "function" ? Object.assign({}, main) : {},
            ),
          }
        : main;
    }
    /** node file.js */
    runFile(name) {
      const { realm } = this;
      realm.frames = [{ node: MAIN }];
      this.main = this.file(name);
      return this.run(() => {
        try {
          for (const p of this.o.preload || []) this.load(p, { name: `${this.o.cwd()}/[preload]` });
          this.start(this.main);
        } finally {
          realm.frames = [];
        }
      });
    }
    /** What a program without a file finds: require and the modules by their names. */
    prepare(name) {
      const { realm } = this;
      const from = { name: `${this.o.cwd()}/${name}` };
      const m = { exports: {} };
      realm.global.let(
        "require",
        Object.assign((n) => this.load(n, from), { cache: {} }),
      );
      realm.global.let("module", m);
      realm.global.let("exports", m.exports);
      realm.global.let("__filename", name);
      realm.global.let("__dirname", ".");
      for (const n of BUILTIN)
        if (!/\//.test(n) && !(n in realm.globals) && n !== "test")
          Object.defineProperty(realm.globals, n, {
            get: () => this.builtin(n),
            enumerable: false,
            configurable: true,
          });
    }
    /** node -e / -p */
    evaluate(code, { print = false, module = false } = {}) {
      const { realm } = this;
      this.prepare("[eval]");
      this.main = {
        name: "[eval]:1".slice(0, 6),
        src: code,
        module,
        exports: {},
        out: {},
        meta: { url: "file:///[eval1]" },
      };
      return this.run(() => {
        realm.frames = [{ node: ["node:internal/process/execution:83:51", "node:internal/main/eval_string:30:3"] }];
        const p = realm.script(this.main, new IG.js.Scope(realm.global));
        p.seen = true;
        realm.frames = [];
        if (p.state === "rejected") throw p.value;
        if (print)
          this.o.out(`${format([p.state === "fulfilled" ? p.value : undefined], { Promise: realm.Promise })}\n`);
      });
    }
    /** A line of the REPL: {text}, {more: true} when it goes on, or {code} when the process has ended. */
    type(code) {
      const { realm } = this;
      if (!this.typed) {
        this.typed = { name: "REPL1", module: true, exports: {}, out: {}, meta: {} };
        this.nth = 0;
        this.known = new Set(); // let, const and class cannot be declared twice
        this.prepare("<repl>");
      }
      const show = (v) => `${inspect(v, { Promise: realm.Promise })}\n`;
      const wrong = (e) => {
        // the line itself is not a place worth naming
        if (e instanceof Error)
          hide(e, { stack: String(e.stack).replace(/\n {4}at REPL\d+:\d+:\d+(?!.*\n.*REPL)/, "") });
        return `Uncaught ${show(e).replace(/^\[([^\n]*)\]\n$/, e instanceof Error ? "$1\n" : "$&")}`;
      };
      const tries = /^\s*\{/.test(code) && !/;\s*$/.test(code) ? [`(${code})`, code] : [code];
      for (const src of tries) {
        this.typed = Object.assign({}, this.typed, { src, name: `REPL${this.nth + 1}` });
        let names;
        try {
          names = IG.js.lexical(IG.js.parse(src, { module: true }));
        } catch (e) {
          if (!(e instanceof IG.js.Bad)) throw e;
          if (src !== tries[tries.length - 1]) continue;
          if (/end of input|Unterminated template|missing \) after/.test(e.message) && e.at >= src.trimEnd().length - 1)
            return { more: true };
          return { text: `Uncaught SyntaxError: ${e.message}\n` };
        }
        const again = names.find((n) => this.known.has(n));
        if (again) return { text: `Uncaught SyntaxError: Identifier '${again}' has already been declared\n` };
        for (const n of names) this.known.add(n);
        let text = "";
        this.nth++;
        const r = this.run(() => {
          realm.frames = [];
          const p = realm.script(this.typed, realm.global);
          p.seen = true;
          this.loop(() => p.state !== "pending");
          if (p.state === "rejected") text = wrong(p.value);
          else {
            text = show(p.value);
            realm.global.let("_", p.value);
          }
        });
        // a program that waits (a server, a timer) goes on behind the prompt
        return this.gone && r.code !== undefined && !this.idle ? { text: "", code: r.code } : { text };
      }
      return {};
    }

    /* -------- what every program finds */
    globals() {
      const { o, realm } = this;
      const { Promise } = realm;
      const node = this;
      const opt = { Promise };
      let group = 0;
      const print =
        (say) =>
        (...args) => {
          const pad = " ".repeat(group);
          o[say]((group ? format(args, opt).replace(/^/gm, pad) : format(args, opt)) + "\n");
        };
      const counts = {};
      const clocks = {};
      const took = (from) => {
        const ms = o.now() - from;
        return ms >= 1000 ? `${(ms / 1000).toFixed(3)}s` : `${(ms + 0.142).toFixed(3)}ms`;
      };
      const console = {
        log: print("out"),
        info: print("out"),
        debug: print("out"),
        warn: print("err"),
        error: print("err"),
        dir: (v, k) => o.out(inspect(v, Object.assign({}, opt, k)) + "\n"),
        trace: (...a) => o.err(`Trace${a.length ? `: ${format(a, opt)}` : ""}${realm.trace()}\n`),
        assert: (ok, ...a) => {
          if (!ok) o.err(`Assertion failed${a.length ? `: ${format(a, opt)}` : ""}\n`);
        },
        group: (...a) => {
          if (a.length) console.log(...a);
          group += 2;
        },
        groupEnd: () => (group = Math.max(0, group - 2)) && undefined,
        count: (k = "default") => console.log(`${k}: ${(counts[k] = (counts[k] || 0) + 1)}`),
        time: (k = "default") => void (clocks[k] = o.now()),
        timeEnd: (k = "default") => console.log(`${k}: ${took(clocks[k] || o.now())}`),
        timeLog: (k = "default", ...a) => console.log(`${k}: ${took(clocks[k] || o.now())}`, ...a),
        table: (v) => o.out(table(v) + "\n"),
      };
      const stream = (say, fd) =>
        Object.assign(new EventEmitter(), {
          write: (t, how, f) => {
            o[say](t instanceof Uint8Array ? Buffer.from(t).toString() : String(t));
            const g = typeof how === "function" ? how : f;
            if (g) realm.ticks.push(g);
            return true;
          },
          end: () => undefined,
          isTTY: o.tty || undefined,
          columns: o.tty ? 80 : undefined,
          fd,
        });
      const process = (this.process = Object.assign(new EventEmitter(), {
        env: new Proxy(o.env, {
          set: (t, k, v) => ((t[k] = String(v)), true),
          get: (t, k) => (Object.prototype.hasOwnProperty.call(t, k) ? t[k] : undefined),
          has: (t, k) => Object.prototype.hasOwnProperty.call(t, k),
        }),
        argv: o.argv,
        argv0: "node",
        execArgv: [],
        execPath: o.argv[0],
        pid: o.pid,
        ppid: o.pid === 1 ? 0 : 1,
        platform: "linux",
        arch: "x64",
        title: "node",
        version: `v${o.version}`,
        versions: { node: o.version, v8: "11.3.244.8-node.23", uv: "1.46.0", openssl: "3.0.13+quic" },
        release: { name: "node", lts: "Iron" },
        cwd: () => o.cwd(),
        chdir: (d) => o.chdir(d),
        exit: (c) => node.exit(c),
        nextTick: (f, ...a) => void realm.ticks.push(() => f(...a)),
        uptime: () => (o.now() - node.started) / 1000 + 0.031,
        hrtime: Object.assign(
          (from) => {
            const ms = o.now();
            const t = [Math.floor(ms / 1000), (ms % 1000) * 1e6];
            return from ? [t[0] - from[0], t[1] - from[1]] : t;
          },
          { bigint: () => BigInt(o.now()) * 1000000n },
        ),
        memoryUsage: () => ({
          rss: 44302336,
          heapTotal: 6537216,
          heapUsed: 4892112,
          external: 1348371,
          arrayBuffers: 10515,
        }),
        cpuUsage: () => ({ user: 31542, system: 9871 }),
        getuid: () => (o.host.users[o.sh.user] || { uid: 0 }).uid,
        getgid: () => (o.host.users[o.sh.user] || { gid: 0 }).gid,
        kill: (pid, sig) => {
          if (pid === o.pid) throw new Exit(sig === 0 ? 0 : 143);
          return true;
        },
        emitWarning: (w) =>
          o.err(
            `(node:${o.pid}) ${w instanceof Error ? w : `Warning: ${w}`}\n(Use \`node --trace-warnings ...\` to show where the warning was created)\n`,
          ),
        stdout: stream("out", 1),
        stderr: stream("err", 2),
        exitCode: undefined,
      }));
      process.stdin = this.readable(o.stdin || "");
      process.stdin.isTTY = o.tty || undefined;
      const zero = (f) => ({ value: f, configurable: true, writable: true });
      const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
      const two = (n) => String(n).padStart(2, "0");
      // the clock and the time zone are those of the simulated machine
      class SimDate extends Date {
        constructor(...a) {
          if (!a.length) super(o.now());
          else if (a.length === 1)
            super(
              typeof a[0] === "string" && /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(a[0])
                ? `${a[0].replace(" ", "T")}Z`
                : a[0],
            );
          else super(Date.UTC(.../** @type {[any]} */ (a)));
        }
        static now() {
          return o.now();
        }
        toString() {
          if (Number.isNaN(this.getTime())) return "Invalid Date";
          return `${this.toDateString()} ${this.toTimeString()}`;
        }
        toDateString() {
          return `${DAYS[this.getUTCDay()]} ${MONTHS[this.getUTCMonth()]} ${two(this.getUTCDate())} ${this.getUTCFullYear()}`;
        }
        toTimeString() {
          return `${two(this.getUTCHours())}:${two(this.getUTCMinutes())}:${two(this.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`;
        }
        getTimezoneOffset() {
          return 0;
        }
      }
      Object.defineProperty(SimDate, "name", { value: "Date" });
      for (const k of ["FullYear", "Month", "Date", "Day", "Hours", "Minutes", "Seconds", "Milliseconds"]) {
        Object.defineProperty(SimDate.prototype, `get${k}`, zero(Date.prototype[`getUTC${k}`]));
        if (k !== "Day") Object.defineProperty(SimDate.prototype, `set${k}`, zero(Date.prototype[`setUTC${k}`]));
      }
      for (const k of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"])
        Object.defineProperty(SimDate.prototype, k, {
          configurable: true,
          writable: true,
          value(lang, more) {
            return Date.prototype[k].call(this, lang || "en-US", Object.assign({ timeZone: "UTC" }, more));
          },
        });
      const timer =
        (every, now) =>
        (f, ms, ...args) => {
          if (typeof f !== "function")
            throw Object.assign(
              new TypeError(`The "callback" argument must be of type function. Received ${inspect(f)}`),
              {
                code: "ERR_INVALID_ARG_TYPE",
              },
            );
          const wait = now ? 0 : Math.max(1, Number(ms) || 1);
          const t = {
            id: ++node.seq,
            due: o.now() + (now ? 1 : wait),
            every: every ? wait : 0,
            f,
            args: now ? [ms, ...args].filter((x) => x !== undefined) : args,
            now,
            ref: true,
          };
          const me = {
            hasRef: () => t.ref,
            ref: () => ((t.ref = true), me),
            unref: () => ((t.ref = false), me),
            refresh: () => ((t.due = o.now() + wait), me),
          };
          class Timeout {}
          t.me = hide(Object.assign(new Timeout(), { _idleTimeout: wait }), Object.assign(me, { timer: t }));
          hide(t.me, { [Symbol.toPrimitive]: () => t.id });
          node.timers.push(t);
          return t.me;
        };
      const clear = (t) => {
        const hit = t && t.timer ? t.timer : node.timers.find((x) => x.id === Number(t));
        if (hit) hit.gone = true;
      };
      let seed = U.hash(`${o.now()}${o.pid}`);
      const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
      const math = Object.create(Object.prototype, Object.getOwnPropertyDescriptors(Math));
      math.random = random;
      this.random = random;
      const g = {
        console,
        process,
        Buffer,
        URL,
        URLSearchParams,
        Promise,
        Date: SimDate,
        Math: math,
        JSON: Object.assign(Object.create(Object.prototype, { [Symbol.toStringTag]: { value: "JSON" } }), {
          parse: (text, f) => parseJson(text, f, node.major >= 22),
          stringify: (...a) => {
            try {
              return JSON.stringify(.../** @type {[any]} */ (a));
            } catch (e) {
              throw /circular|cyclic/i.test(e.message)
                ? new TypeError(
                    "Converting circular structure to JSON\n    --> starting at object with constructor 'Object'\n    --- property 'self' closes the circle",
                  )
                : e;
            }
          },
        }),
        setTimeout: timer(false),
        setInterval: timer(true),
        setImmediate: timer(false, true),
        clearTimeout: clear,
        clearInterval: clear,
        clearImmediate: clear,
        queueMicrotask: (f) => void realm.micro.push(f),
        structuredClone: (v) => U.clone(v),
        fetch: (url, how) => this.fetch(url, how),
        performance: { now: () => o.now() - node.started + 31.4, timeOrigin: node.started },
        crypto: null,
        undefined,
        NaN,
        Infinity,
      };
      for (const f of [
        Object,
        Array,
        String,
        Number,
        Boolean,
        Symbol,
        BigInt,
        Map,
        Set,
        WeakMap,
        WeakSet,
        RegExp,
        Error,
        TypeError,
        RangeError,
        SyntaxError,
        ReferenceError,
        EvalError,
        URIError,
        AggregateError,
        Uint8Array,
        Uint16Array,
        Uint32Array,
        Int8Array,
        Int16Array,
        Int32Array,
        Float32Array,
        Float64Array,
        ArrayBuffer,
        DataView,
        Proxy,
        parseInt,
        parseFloat,
        isNaN,
        isFinite,
        encodeURIComponent,
        decodeURIComponent,
        encodeURI,
        decodeURI,
      ])
        g[f.name] = f;
      Object.assign(g, { Reflect, Intl });
      g.Function = realm.Function;
      g.globalThis = g.global = g;
      Object.defineProperty(g, "crypto", {
        get: () => this.builtin("crypto").webcrypto,
        enumerable: true,
        configurable: true,
      });
      return g;
    }

    /* -------- streams */
    /** Something to read: on("data"), pipe() or for await. */
    readable(text) {
      const { realm } = this;
      const all = text instanceof Uint8Array ? text : Buffer.from(String(text));
      const s = new EventEmitter();
      let how = null;
      let given = false;
      const chunk = () => (how ? all.toString(how) : all);
      const flow = () => {
        if (given) return;
        given = true;
        realm.ticks.push(() => {
          if (all.length) s.emit("data", chunk());
          realm.ticks.push(() => {
            s.emit("end");
            s.emit("close");
          });
        });
      };
      hide(s, {
        onListen: (name) => {
          if (name === "data" || name === "end" || name === "readable") flow();
        },
        setEncoding: (h) => ((how = h || "utf8"), s),
        resume: () => (flow(), s),
        pause: () => s,
        pipe: (to) => {
          s.on("data", (d) => to.write(d));
          s.on("end", () => to.end());
          return to;
        },
        [Symbol.asyncIterator]: () => {
          let n = all.length ? 0 : 1;
          given = true;
          return {
            next: () => realm.Promise.resolve(n++ ? { done: true, value: undefined } : { done: false, value: chunk() }),
          };
        },
        destroy: () => s,
        body: all,
      });
      return s;
    }
    err(code, syscall, more, text) {
      const no = {
        ENOENT: -2,
        EACCES: -13,
        EEXIST: -17,
        ENOTDIR: -20,
        EISDIR: -21,
        ENOTEMPTY: -39,
        EADDRINUSE: -98,
        ECONNREFUSED: -111,
        ENOTFOUND: -3008,
        ETIMEDOUT: -110,
        ECONNRESET: -104,
        EHOSTUNREACH: -113,
      };
      return Object.assign(new Error(text), { errno: no[code], code, syscall }, more);
    }

    /* -------- http */
    server(options, handler) {
      const s = Object.assign(new EventEmitter(), { listening: false, timeout: 0, keepAliveTimeout: 5000 });
      const f = typeof options === "function" ? options : handler;
      if (f) s.on("request", f);
      const node = this;
      Object.setPrototypeOf(s, Object.create(EventEmitter.prototype, { constructor: { value: this.Server } }));
      hide(s, {
        listen: (...a) => {
          const cb = a.find((x) => typeof x === "function");
          const how =
            a[0] && typeof a[0] === "object" ? a[0] : { port: a[0], host: typeof a[1] === "string" ? a[1] : undefined };
          const given = how.port === undefined || typeof how.port === "function" ? 0 : how.port;
          const port = Number(given) || 34567 + node.servers.length;
          if (Number(given) > 65535 || Number(given) < 0 || Number.isNaN(Number(given)))
            throw Object.assign(
              new RangeError(
                `options.port should be >= 0 and < 65536. Received ${typeof given === "string" ? `type string ('${given}')` : `type number (${given})`}.`,
              ),
              {
                code: "ERR_SOCKET_BAD_PORT",
              },
            );
          const { host } = how;
          const taken = node.servers.some((x) => x.port === port) || node.o.taken(port);
          const no = port < 1024 && node.o.privileged && !node.o.privileged(port);
          node.realm.ticks.push(() => {
            if (taken || no) {
              const code = taken ? "EADDRINUSE" : "EACCES";
              const addr = host || "::";
              const e = node.err(
                code,
                "listen",
                { address: addr, port },
                `listen ${code}: ${taken ? "address already in use" : "permission denied"} ${addr}:${port}`,
              );
              const text = `${e.name}: ${e.message}${["Server.setupListenHandle [as _listen2] (node:net:1904:16)", "listenInCluster (node:net:1961:12)", "Server.listen (node:net:2063:7)"].map((l) => `\n    at ${l}`).join("")}`;
              node.realm.marked.add(e);
              hide(e, {
                stack: `${text}\nEmitted 'error' event on Server instance at:\n    at emitErrorNT (node:net:1940:8)\n    at process.processTicksAndRejections (node:internal/process/task_queues:82:21)`,
                head: "node:events:497\n      throw er; // Unhandled 'error' event\n      ^\n",
              });
              s.emit("error", e);
              return;
            }
            s.listening = true;
            node.servers.push({ port, host, s });
            node.call(
              () => (s.emit("listening"), cb && cb.call(s)),
              s,
              [],
              [
                "Object.onceWrapper (node:events:632:28)",
                "Server.emit (node:events:518:28)",
                "emitListeningNT (node:net:1920:10)",
              ],
              "Server.<anonymous>",
            );
          });
          Object.assign(s, hide({}, {}));
          hide(s, { bound: { address: host || "::", family: host && /\./.test(host) ? "IPv4" : "IPv6", port } });
          return s;
        },
        close: (cb) => {
          node.servers = node.servers.filter((x) => x.s !== s);
          s.listening = false;
          realmTick(node, () => (s.emit("close"), cb && cb()));
          return s;
        },
        address: () => s.bound || null,
        setTimeout: () => s,
        closeAllConnections: () => undefined,
        closeIdleConnections: () => undefined,
        ref: () => s,
        unref: () => s,
      });
      return s;
    }
    get Server() {
      return this.serverClass || (this.serverClass = { Server: function () {} }.Server);
    }
    /** A request to one of the servers: what curl gets. */
    handle(server, req, src) {
      const { realm } = this;
      const { o } = this;
      const headers = {};
      const rawHeaders = [];
      const name = Object.keys(req.headers || {}).find((k) => k.toLowerCase() === "host");
      const all = Object.assign(
        name ? {} : { Host: `${req.name || req.host}${req.port === 80 ? "" : `:${req.port}`}` },
        { "User-Agent": req.agent || "curl/8.5.0", "Accept": "*/*" },
        req.headers,
      );
      if (req.agent === "-") delete all["User-Agent"];
      if (req.body && !Object.keys(all).some((k) => /^content-length$/i.test(k)))
        all["Content-Length"] = String(Buffer.byteLength(req.body));
      for (const [k, v] of Object.entries(all)) {
        headers[k.toLowerCase()] = String(v);
        rawHeaders.push(k, String(v));
      }
      class IncomingMessage {}
      class ServerResponse {}
      const socket = {
        remoteAddress: `::ffff:${src}`,
        remotePort: 41234,
        encrypted: false,
        on: () => socket,
        setTimeout: () => socket,
      };
      const q = Object.assign(this.readable(req.body || ""), {
        method: req.method,
        url: req.path,
        headers,
        httpVersion: "1.1",
        complete: true,
      });
      hide(q, { rawHeaders, socket, connection: socket });
      Object.setPrototypeOf(q, Object.create(EventEmitter.prototype, { constructor: { value: IncomingMessage } }));
      const out = { head: null, text: [], done: false };
      const sent = new Map(); // small letters → [name, value]
      const r = Object.assign(new EventEmitter(), { statusCode: 200, statusMessage: undefined, sendDate: true });
      Object.setPrototypeOf(r, Object.create(EventEmitter.prototype, { constructor: { value: ServerResponse } }));
      const late = (what) => {
        if (out.head)
          throw Object.assign(new Error(`Cannot ${what} headers after they are sent to the client`), {
            code: "ERR_HTTP_HEADERS_SENT",
          });
      };
      const add = (t, how) => {
        if (t === undefined || t === null || typeof t === "function") return;
        if (typeof t !== "string" && !(t instanceof Uint8Array))
          throw Object.assign(
            new TypeError(
              `The "chunk" argument must be of type string or an instance of Buffer or Uint8Array. Received ${typeof t === "object" ? `an instance of ${className(t)}` : `type ${typeof t} (${inspect(t)})`}`,
            ),
            { code: "ERR_INVALID_ARG_TYPE" },
          );
        out.text.push(
          t instanceof Uint8Array
            ? Buffer.from(t).toString()
            : Buffer.from(t, typeof how === "string" ? how : "utf8").toString(),
        );
      };
      const head = (size) => {
        if (out.head) return;
        out.head = { status: r.statusCode, message: r.statusMessage, headers: [...sent.values()], size };
      };
      Object.defineProperty(r, "headersSent", { get: () => !!out.head, configurable: true });
      hide(r, {
        setHeader: (k, v) => {
          late("set");
          if (v === undefined)
            throw Object.assign(new TypeError(`Invalid value "undefined" for header "${k}"`), {
              code: "ERR_HTTP_INVALID_HEADER_VALUE",
            });
          sent.set(k.toLowerCase(), [k, Array.isArray(v) ? v.map(String) : String(v)]);
          return r;
        },
        getHeader: (k) => (sent.get(k.toLowerCase()) || [])[1],
        getHeaders: () => Object.fromEntries([...sent].map(([k, v]) => [k, v[1]])),
        getHeaderNames: () => [...sent.keys()],
        hasHeader: (k) => sent.has(k.toLowerCase()),
        removeHeader: (k) => void sent.delete(k.toLowerCase()),
        appendHeader: (k, v) => {
          const was = sent.get(k.toLowerCase());
          sent.set(k.toLowerCase(), [k, was ? [].concat(was[1], v) : v]);
          return r;
        },
        writeHead: (code, a, b) => {
          late("write");
          r.statusCode = code;
          const more = typeof a === "string" ? ((r.statusMessage = a), b) : a;
          for (const [k, v] of Object.entries(more || {}))
            sent.set(k.toLowerCase(), [k, Array.isArray(v) ? v : String(v)]);
          head(null);
          return r;
        },
        flushHeaders: () => head(null),
        write: (t, how) => {
          if (out.done) throw Object.assign(new Error("write after end"), { code: "ERR_STREAM_WRITE_AFTER_END" });
          head(null);
          add(t, how);
          return true;
        },
        end: (t, how, f) => {
          if (out.done) return r;
          add(t, how);
          head(
            out.text.length || !/^(1..|204|304)$/.test(String(r.statusCode))
              ? Buffer.byteLength(out.text.join(""))
              : undefined,
          );
          out.done = true;
          r.writableEnded = true;
          const g = [t, how, f].find((x) => typeof x === "function");
          realm.ticks.push(() => {
            r.emit("finish");
            r.emit("close");
            if (g) g();
          });
          return r;
        },
        status: undefined,
        req: q,
        socket,
        connection: socket,
        out,
      });
      delete r.status;
      hide(q, { res: r });
      const was = realm.frames;
      try {
        this.late();
        const plain = server.s.listeners("request").some((f) => META.has(f.of || f));
        this.call(() => server.s.emit("request", q, r), server.s, [], ON_REQUEST, plain ? "Server.<anonymous>" : "");
        this.loop(() => out.done);
      } catch (e) {
        if (!(e instanceof Exit)) throw e;
        this.down(e.code);
        return { error: "curl: (52) Empty reply from server" };
      } finally {
        realm.frames = was;
      }
      if (!out.done)
        return { error: `curl: (28) Operation timed out after 0 milliseconds with 0 bytes received`, hangs: true };
      this.settle();
      const h = out.head;
      const body = out.text.join("");
      const headers1 = {};
      let type = "";
      for (const [k, v] of h.headers) {
        if (k.toLowerCase() === "content-type") type = v;
        headers1[k] = v;
      }
      if (h.size === null && !sent.has("content-length")) headers1["Transfer-Encoding"] = "chunked";
      void o;
      return {
        status: h.status,
        reason: h.message,
        body,
        type,
        server: "node",
        headers: headers1,
        location: (sent.get("location") || [])[1],
        length: h.size === undefined ? null : undefined,
      };
    }
    /** The program has ended while it was serving. */
    down(code) {
      this.servers = [];
      if (this.o.down) this.o.down(code);
    }
    /** An HTTP request of the program: {status, headers, body} or {error (code of Node.js), text}. */
    ask(url, { method = "GET", headers = {}, body = "" } = {}) {
      const { o } = this;
      const u = new URL(url);
      const h = {};
      for (const [k, v] of Object.entries(headers)) h[k] = String(v);
      const r = o.http(u.href, {
        method,
        headers: h,
        body: body || "",
        agent:
          Object.entries(h)
            .filter(([k]) => /^user-agent$/i.test(k))
            .map((e) => e[1])[0] || "node",
      });
      o.sleep(3);
      if (r.error) {
        const n = Number((/^curl: \((\d+)\)/.exec(r.error) || [])[1]);
        const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
        const ip = /^[\d.]+$/.test(u.hostname)
          ? u.hostname
          : u.hostname === "localhost"
            ? "127.0.0.1"
            : o.ip(u.hostname) || u.hostname;
        const e =
          n === 6
            ? this.err("ENOTFOUND", "getaddrinfo", { hostname: u.hostname }, `getaddrinfo ENOTFOUND ${u.hostname}`)
            : n === 28
              ? this.err("ETIMEDOUT", "connect", { address: ip, port }, `connect ETIMEDOUT ${ip}:${port}`)
              : n === 52
                ? this.err("ECONNRESET", "read", {}, "socket hang up")
                : this.err("ECONNREFUSED", "connect", { address: ip, port }, `connect ECONNREFUSED ${ip}:${port}`);
        this.realm.marked.add(e);
        hide(e, {
          stack: `Error: ${e.message}\n    at ${n === 6 ? "GetAddrInfoReqWrap.onlookup [as oncomplete] (node:dns:109:26)" : "TCPConnectWrap.afterConnect [as oncomplete] (node:net:1607:16)"}`,
        });
        return { error: e };
      }
      const heads = {};
      for (const [k, v] of IG.httpHead.headersOf(r, o.now()))
        heads[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v);
      return { status: r.status, headers: heads, body: String(r.body || "") };
    }
    fetch(url, how = {}) {
      const { Promise } = this.realm;
      return new Promise((ok, no) => {
        const u = String(url && url.href ? url.href : url);
        let r;
        try {
          for (let i = 0; i < 10; i++) {
            r = this.ask(
              r && r.headers ? new URL(r.headers.location, u).href : u,
              Object.assign({}, how, { body: how.body === undefined ? "" : String(how.body) }),
            );
            if (r.error || !/^30[12378]$/.test(String(r.status)) || !r.headers.location) break;
          }
        } catch (e) {
          if (/** @type {any} */ (e).code === "ERR_INVALID_URL") {
            const err = new TypeError(`Failed to parse URL from ${u}`);
            hide(err, { cause: e });
            return no(this.realm.mark(err));
          }
          throw e;
        }
        if (r.error) {
          const e = new TypeError("fetch failed");
          this.realm.marked.add(e);
          hide(e, {
            cause: r.error,
            stack:
              "TypeError: fetch failed\n    at node:internal/deps/undici/undici:13185:13\n    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
          });
          return no(e);
        }
        const { headers } = r;
        class Response {}
        ok(
          hide(
            Object.assign(new Response(), {
              status: r.status,
              statusText: STATUS[r.status] || "",
              ok: r.status >= 200 && r.status < 300,
              url: u,
              redirected: false,
            }),
            {
              headers: hide(Object.assign({}, headers), {
                get: (k) => (headers[k.toLowerCase()] === undefined ? null : headers[k.toLowerCase()]),
                has: (k) => k.toLowerCase() in headers,
                entries: () => Object.entries(headers)[Symbol.iterator](),
                forEach: (f) => Object.entries(headers).forEach(([k, v]) => f(v, k)),
                [Symbol.iterator]: () => Object.entries(headers)[Symbol.iterator](),
              }),
              text: () => Promise.resolve(r.body),
              json: () => new Promise((yes) => yes(parseJson(r.body))),
              arrayBuffer: () => Promise.resolve(Buffer.from(r.body)),
            },
          ),
        );
      });
    }

    /* -------- modules of Node.js */
    builtin(name) {
      if (!this.modules[name]) {
        const make = LIB[name];
        if (make) this.modules[name] = make(this);
        else {
          this.o.err(
            IG.t("ℹ このシミュレータの Node.js は標準モジュールの一部だけに対応しています（{0} はありません）。\n", {
              0: name,
            }),
          );
          this.modules[name] = {};
        }
      }
      return this.modules[name];
    }
    /** A package from npm that this simulator knows, once it is installed. */
    library(name) {
      if (!PACKAGES[name]) return null;
      return this.modules[`npm:${name}`] || (this.modules[`npm:${name}`] = PACKAGES[name](this));
    }
  }
  const realmTick = (node, f) => node.realm.ticks.push(f);

  function table(v) {
    if (!v || typeof v !== "object") return format([v]);
    const rows = (Array.isArray(v) ? v.map((x, i) => [String(i), x]) : Object.entries(v)).map(([k, x]) => [k, x]);
    const cols = [];
    let plain = false;
    for (const [, x] of rows)
      if (x && typeof x === "object") {
        for (const k of Object.keys(x)) if (!cols.includes(k)) cols.push(k);
      } else plain = true;
    const head = ["(index)"].concat(cols, plain ? ["Values"] : []);
    const text = (x) => (x === undefined ? "" : inspect(x, { depth: 0 }));
    const body = rows.map(([k, x]) =>
      [k].concat(
        cols.map((c) => (x && typeof x === "object" && c in x ? text(x[c]) : "")),
        plain ? [x && typeof x === "object" ? "" : text(x)] : [],
      ),
    );
    const width = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)) + 2);
    const row = (r) => `│${r.map((c, i) => ` ${c}`.padEnd(width[i])).join("│")}│`;
    const rule = (a, b, c) => a + width.map((w) => "─".repeat(w)).join(b) + c;
    return [rule("┌", "┬", "┐"), row(head), rule("├", "┼", "┤"), ...body.map(row), rule("└", "┴", "┘")].join("\n");
  }

  /* ================================================================ the modules */
  const posix = {
    sep: "/",
    delimiter: ":",
    join: (...a) => {
      const p = a.filter(Boolean).join("/");
      if (!p) return ".";
      const abs = p.startsWith("/");
      const out = VFS.norm(p, "/").slice(1);
      if (abs) return `/${out}${/\/$/.test(p) && out ? "/" : ""}`;
      // .. above the start of a relative path stays
      const parts = [];
      for (const x of p.split("/")) {
        if (!x || x === ".") continue;
        if (x === ".." && parts.length && parts[parts.length - 1] !== "..") parts.pop();
        else parts.push(x);
      }
      return parts.join("/") || ".";
    },
    basename: (p, ext = "") => {
      const b = p.replace(/\/+$/, "").split("/").pop();
      return ext && b.endsWith(ext) && b !== ext ? b.slice(0, -ext.length) : b;
    },
    dirname: (p) => {
      const d = p.replace(/\/+$/, "").replace(/\/?[^/]*$/, "");
      return d || (p.startsWith("/") ? "/" : ".");
    },
    extname: (p) => (/^.+(\.[^./]*)$/.exec(p.split("/").pop()) || [0, ""])[1],
    isAbsolute: (p) => p.startsWith("/"),
    normalize: (p) => posix.join(p),
    parse: (p) => {
      const base = posix.basename(p);
      const ext = posix.extname(p);
      return {
        root: p.startsWith("/") ? "/" : "",
        dir: posix.dirname(p).replace(/^\.$/, ""),
        base,
        ext,
        name: ext ? base.slice(0, -ext.length) : base,
      };
    },
    format: (o) => `${o.dir || o.root || ""}${o.dir ? "/" : ""}${o.base || `${o.name || ""}${o.ext || ""}`}`,
  };
  const pathOf = (node) => {
    const p = Object.assign({}, posix, {
      resolve: (...a) => a.reduce((at, x) => VFS.norm(x, at), node.o.cwd()),
      relative: (from, to) => {
        const a = p.resolve(from).split("/").filter(Boolean);
        const b = p.resolve(to).split("/").filter(Boolean);
        while (a.length && b.length && a[0] === b[0]) {
          a.shift();
          b.shift();
        }
        return a
          .map(() => "..")
          .concat(b)
          .join("/");
      },
    });
    p.posix = p;
    return p;
  };

  function fsOf(node) {
    const { o } = node;
    const v = o.host.vfs;
    const at = (p) => VFS.norm(p instanceof URL ? p.pathname : String(p), o.cwd());
    const bad = (code, call, p, to) => {
      const TEXT = {
        ENOENT: "no such file or directory",
        EACCES: "permission denied",
        EEXIST: "file already exists",
        EISDIR: "illegal operation on a directory",
        ENOTDIR: "not a directory",
        ENOTEMPTY: "directory not empty",
        EROFS: "read-only file system",
      };
      return node.err(
        code,
        call,
        code === "EISDIR" ? {} : Object.assign({ path: p }, to ? { dest: to } : {}),
        `${code}: ${TEXT[code]}, ${call}${code === "EISDIR" ? "" : ` '${p}'${to ? ` -> '${to}'` : ""}`}`,
      );
    };
    const encoding = (x) => (typeof x === "string" ? x : x && x.encoding);
    const stat = (p, call = "stat") => {
      const f = at(p);
      if (!v.exists(f)) throw bad("ENOENT", call, p);
      const n = v.node(f);
      class Stats {}
      const when = new node.realm.globals.Date(n.mtime || 0);
      return hide(
        Object.assign(new Stats(), {
          mode: (n.type === "d" ? 0o40000 : 0o100000) | n.mode,
          uid: (o.host.users[n.owner] || { uid: 0 }).uid,
          gid: (o.host.groups[n.group] || { gid: 0 }).gid,
          size: n.type === "d" ? 4096 : v.fileSize(n),
          mtimeMs: n.mtime,
          mtime: when,
          ctime: when,
          birthtime: when,
        }),
        { isFile: () => n.type === "f", isDirectory: () => n.type === "d", isSymbolicLink: () => n.type === "l" },
      );
    };
    const write = (p, data, how, append) => {
      const f = at(p);
      if (v.isDir(f)) throw bad("EISDIR", "open", p);
      if (!v.isDir(VFS.parent(f))) throw bad("ENOENT", "open", p);
      if (!o.sh.canWrite(f)) throw bad(o.host.readOnly && o.host.readOnly(f) ? "EROFS" : "EACCES", "open", p);
      const text = data instanceof Uint8Array ? Buffer.from(data).toString() : String(data);
      const fresh = !v.exists(f);
      v.write(
        f,
        text,
        Object.assign(
          { append: append || encoding({ encoding: how && how.flag }) === "a" },
          fresh ? { owner: o.sh.user, group: o.host.primaryGroup(o.sh.user) } : {},
        ),
      );
    };
    const sync = {
      readFileSync: (p, how) => {
        if (p === 0) return encoding(how) ? o.stdin || "" : Buffer.from(o.stdin || "");
        const f = at(p);
        if (v.isDir(f)) throw bad("EISDIR", "read", p);
        if (!v.isFile(f)) throw bad("ENOENT", "open", p);
        if (!o.sh.canRead(f)) throw bad("EACCES", "open", p);
        const t = v.read(f);
        return encoding(how) ? t : Buffer.from(t);
      },
      writeFileSync: (p, data, how) => write(p, data, how, false),
      appendFileSync: (p, data, how) => write(p, data, how, true),
      existsSync: (p) => v.exists(at(p)),
      statSync: (p, how) => {
        if (how && how.throwIfNoEntry === false && !v.exists(at(p))) return undefined;
        return stat(p);
      },
      lstatSync: (p) => stat(p, "lstat"),
      accessSync: (p) => {
        if (!v.exists(at(p))) throw bad("ENOENT", "access", p);
      },
      readdirSync: (p, how) => {
        const f = at(p);
        if (!v.exists(f)) throw bad("ENOENT", "scandir", p);
        if (!v.isDir(f)) throw bad("ENOTDIR", "scandir", p);
        const list = v
          .children(f)
          .slice()
          .sort((a, b) => (a.name < b.name ? -1 : 1));
        class Dirent {}
        return list.map((c) =>
          how && how.withFileTypes
            ? hide(Object.assign(new Dirent(), { name: c.name, parentPath: String(p), path: String(p) }), {
                isFile: () => !c.dir,
                isDirectory: () => !!c.dir,
              })
            : c.name,
        );
      },
      mkdirSync: (p, how) => {
        const f = at(p);
        if (v.exists(f)) {
          if (how && how.recursive) return undefined;
          throw bad("EEXIST", "mkdir", p);
        }
        if (!(how && how.recursive) && !v.isDir(VFS.parent(f))) throw bad("ENOENT", "mkdir", p);
        let top = f;
        while (!v.exists(VFS.parent(top))) top = VFS.parent(top);
        if (!o.sh.canWrite(top)) throw bad("EACCES", "mkdir", p);
        v.mkdirp(f, { owner: o.sh.user, group: o.host.primaryGroup(o.sh.user), ownParents: true });
        return how && how.recursive ? f : undefined;
      },
      unlinkSync: (p) => {
        const f = at(p);
        if (!v.lexists(f)) throw bad("ENOENT", "unlink", p);
        if (!o.host.canDelete(o.sh.user, f)) throw bad("EACCES", "unlink", p);
        v.remove(f);
      },
      rmSync: (p, how) => {
        const f = at(p);
        if (!v.lexists(f)) {
          if (how && how.force) return;
          throw bad("ENOENT", "rm", p);
        }
        if (v.isDir(f) && !(how && how.recursive))
          throw Object.assign(new Error(`Path is a directory: rm returned EISDIR (is a directory) ${p}`), {
            code: "ERR_FS_EISDIR",
          });
        if (!o.host.canDelete(o.sh.user, f)) throw bad("EACCES", "rm", p);
        v.remove(f, true);
      },
      rmdirSync: (p) => {
        const f = at(p);
        if (!v.isDir(f)) throw bad("ENOENT", "rmdir", p);
        if (v.children(f).length) throw bad("ENOTEMPTY", "rmdir", p);
        v.remove(f, true);
      },
      renameSync: (a, b) => {
        if (!v.lexists(at(a))) throw bad("ENOENT", "rename", a, b);
        if (!o.sh.canWrite(at(b)) || !o.host.canDelete(o.sh.user, at(a))) throw bad("EACCES", "rename", a, b);
        v.rename(at(a), at(b));
      },
      copyFileSync: (a, b) => {
        if (!v.isFile(at(a))) throw bad("ENOENT", "copyfile", a, b);
        write(b, v.read(at(a)), {}, false);
      },
      chmodSync: (p, mode) => {
        if (!v.exists(at(p))) throw bad("ENOENT", "chmod", p);
        v.chmod(at(p), typeof mode === "string" ? parseInt(mode, 8) : mode);
      },
    };
    const fs = Object.assign({}, sync, { promises: {}, constants: { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 } });
    // How many turns of the event loop a call takes: a file is opened, looked at, read and closed one after the other
    const TURNS = { readFile: 4, writeFile: 3, appendFile: 3 };
    const after = (turns, f) => {
      node.held = (node.held || 0) + 1;
      const step = (left) =>
        node.realm.globals.setImmediate(() => {
          if (left > 1) return step(left - 1);
          node.held--;
          f();
        });
      step(turns);
    };
    for (const [k, f] of Object.entries(sync)) {
      const name = k.replace(/Sync$/, "");
      const seen = (e) => {
        // an error of the file system that comes back later has no stack
        node.realm.marked.add(e);
        return hide(e, { stack: `Error: ${e.message}` });
      };
      if (name !== "exists")
        fs.promises[name] = (...a) =>
          new node.realm.Promise((ok, no) => {
            try {
              const r = f(...a);
              after(TURNS[name] || 1, () => ok(r));
            } catch (e) {
              after(1, () => no(seen(e)));
            }
          });
      fs[name] = (...a) => {
        const cb = a.pop();
        let r;
        let err = null;
        try {
          r = f(...a);
        } catch (e) {
          err = seen(e);
        }
        after(err ? 1 : TURNS[name] || 1, () => {
          if (name === "exists") cb(r);
          else if (err) cb(err);
          else cb(null, r);
        });
      };
    }
    fs.createReadStream = (p, how) => {
      let text = "";
      let err = null;
      try {
        text = sync.readFileSync(p);
      } catch (e) {
        err = e;
      }
      const s = node.readable(text);
      if (encoding(how)) s.setEncoding(encoding(how));
      if (err) node.realm.ticks.push(() => s.emit("error", err));
      return s;
    };
    fs.createWriteStream = (p, how) => {
      const s = new EventEmitter();
      let first = !(how && how.flags === "a");
      if (first) write(p, "", {}, false);
      return hide(s, {
        write: (t) => {
          write(p, t, {}, !first || true);
          first = false;
          return true;
        },
        end: (t) => {
          if (t !== undefined) write(p, t, {}, true);
          node.realm.ticks.push(() => {
            s.emit("finish");
            s.emit("close");
          });
        },
      });
    };
    fs.watch = () => Object.assign(new EventEmitter(), { close: () => undefined });
    fs.watchFile = () => undefined;
    return fs;
  }

  const hashOf = (node, name) => {
    if (!IG.hash[name])
      throw Object.assign(new Error("Digest method not supported"), { code: "ERR_CRYPTO_INVALID_DIGEST" });
    let text = "";
    const h = {
      update: (t) => {
        text += t instanceof Uint8Array ? Buffer.from(t).toString() : t;
        return h;
      },
      digest: (how) =>
        how === "hex"
          ? IG.hash[name](text)
          : how
            ? Buffer.from(IG.hash[name](text), "hex").toString(how)
            : Buffer.from(IG.hash[name](text), "hex"),
    };
    return h;
  };
  const LIB = {
    "events": () => Object.assign(EventEmitter, { once: undefined }),
    "path": pathOf,
    "fs": fsOf,
    "fs/promises": (node) => node.builtin("fs").promises,
    "buffer": () => ({ Buffer }),
    "console": (node) => node.realm.globals.console,
    "process": (node) => node.process,
    "timers": (node) => {
      const { setTimeout, setInterval, setImmediate, clearTimeout, clearInterval } = node.realm.globals;
      return { setTimeout, setInterval, setImmediate, clearTimeout, clearInterval };
    },
    "timers/promises": (node) => {
      const later = (ms, v) => new node.realm.Promise((ok) => node.realm.globals.setTimeout(() => ok(v), ms));
      return { setTimeout: later, setImmediate: (v) => later(1, v) };
    },
    "util": (node) => {
      const opt = { Promise: node.realm.Promise };
      const { Promise } = node.realm;
      return {
        inspect: Object.assign((v, o) => inspect(v, Object.assign({}, opt, o)), {
          custom: Symbol.for("nodejs.util.inspect.custom"),
        }),
        format: (...a) => format(a, opt),
        promisify:
          (f) =>
          (...a) =>
            f.promise ? f.promise(...a) : new Promise((ok, no) => f(...a, (e, v) => (e ? no(e) : ok(v)))),
        inherits: (a, b) => {
          a.super_ = b;
          Object.setPrototypeOf(a.prototype, b.prototype);
        },
        isDeepStrictEqual: (a, b) => inspect(a, { depth: null }) === inspect(b, { depth: null }),
        types: { isPromise: (v) => v instanceof Promise },
        TextEncoder: class {
          encode(t) {
            return new Uint8Array(utf8(t));
          }
        },
        TextDecoder: class {
          decode(b) {
            return fromUtf8(b);
          }
        },
      };
    },
    "assert": () => {
      const AssertionError = { AssertionError: class extends Error {} }.AssertionError;
      const no = (message, more) =>
        Object.assign(
          new AssertionError(message),
          { name: "AssertionError", generatedMessage: true, code: "ERR_ASSERTION" },
          more,
        );
      const ok = (v, m) => {
        if (!v)
          throw m instanceof Error
            ? m
            : no(m || "The expression evaluated to a falsy value", { actual: v, expected: true, operator: "==" });
      };
      const same = (a, b, m) => {
        if (!Object.is(a, b))
          throw no(m || `Expected values to be strictly equal:\n\n${inspect(a)} !== ${inspect(b)}\n`, {
            actual: a,
            expected: b,
            operator: "strictEqual",
          });
      };
      const deep = (a, b, m) => {
        if (inspect(a, { depth: null }) !== inspect(b, { depth: null }))
          throw no(m || `Expected values to be strictly deep-equal:\n\n${inspect(a)} !== ${inspect(b)}\n`, {
            actual: a,
            expected: b,
            operator: "deepStrictEqual",
          });
      };

      return Object.assign(ok, {
        ok,
        equal: (a, b, m) => ok(a == b, m),
        strictEqual: same,
        deepEqual: deep,
        deepStrictEqual: deep,
        notStrictEqual: (a, b, m) => ok(!Object.is(a, b), m),
        AssertionError,
      });
    },
    "os": (node) => {
      const { host } = node.o;
      return {
        EOL: "\n",
        hostname: () => host.hostname || host.name,
        platform: () => "linux",
        type: () => "Linux",
        arch: () => "x64",
        release: () => host.kernel,
        version: () => "#1 SMP",
        uptime: () => 86400,
        loadavg: () => host.loadavg(),
        totalmem: () => (host.memMiB || 3921) * 1048576,
        freemem: () => Math.round((host.memMiB || 3921) * 0.55) * 1048576,
        cpus: () =>
          Array.from({ length: host.cpus || 2 }, () => ({
            model: "Intel(R) Xeon(R) CPU @ 2.20GHz",
            speed: 2200,
            times: { user: 252020, nice: 0, sys: 30340, idle: 1070356870, irq: 0 },
          })),
        homedir: () => node.o.env.HOME || "/",
        tmpdir: () => "/tmp",
        userInfo: () => ({
          uid: (host.users[node.o.sh.user] || { uid: 0 }).uid,
          gid: 0,
          username: node.o.sh.user,
          homedir: node.o.env.HOME || "/",
          shell: "/bin/bash",
        }),
        networkInterfaces: () => ({
          lo: [
            {
              address: "127.0.0.1",
              netmask: "255.0.0.0",
              family: "IPv4",
              mac: "00:00:00:00:00:00",
              internal: true,
              cidr: "127.0.0.1/8",
            },
          ],
          eth0: [
            {
              address: host.ip,
              netmask: "255.255.0.0",
              family: "IPv4",
              mac: "02:42:ac:11:00:02",
              internal: false,
              cidr: `${host.ip}/16`,
            },
          ],
        }),
      };
    },
    "url": () => ({
      URL,
      URLSearchParams,
      fileURLToPath: (u) => new URL(String(u)).pathname,
      pathToFileURL: (p) => new URL(`file://${p}`),
      parse: (t, q) => {
        const m = /^(?:([a-z]+:)\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(t) || [];
        const [hostname, port] = (m[2] || "").split(":");
        return {
          protocol: m[1] || null,
          host: m[2] || null,
          hostname: hostname || null,
          port: port || null,
          pathname: m[3] || null,
          search: m[4] || null,
          query: q ? Object.fromEntries(new URLSearchParams(m[4] || "")) : (m[4] || "").slice(1) || null,
          hash: m[5] || null,
          path: (m[3] || "") + (m[4] || ""),
          href: t,
        };
      },
    }),
    "querystring": () => ({
      parse: (t) => Object.assign(Object.create(null), Object.fromEntries(new URLSearchParams(t))),
      stringify: (o) => new URLSearchParams(o).toString(),
    }),
    "crypto": (node) => {
      const bytes = (n) => Buffer.of(...Array.from({ length: n }, () => Math.floor(node.random() * 256)));
      const uuid = () => {
        const h = bytes(16).toString("hex");
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${"89ab"[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20)}`;
      };
      return {
        randomBytes: bytes,
        randomUUID: uuid,
        randomInt: (a, b) =>
          b === undefined ? Math.floor(node.random() * a) : a + Math.floor(node.random() * (b - a)),
        createHash: (n) => hashOf(node, n.toLowerCase().replace("-", "")),
        getHashes: () => Object.keys(IG.hash),
        timingSafeEqual: (a, b) => Buffer.from(a).equals(b),
        webcrypto: { randomUUID: uuid, getRandomValues: (a) => a.map(() => Math.floor(node.random() * 256)) },
      };
    },
    "dns": (node) => {
      const find = (name) => (/^[\d.]+$/.test(name) ? name : name === "localhost" ? "127.0.0.1" : node.o.ip(name));
      const lookup = (name, how, cb) => {
        const f = typeof how === "function" ? how : cb;
        const ip = find(name);
        node.realm.globals.setImmediate(() =>
          ip
            ? f(null, ip, 4)
            : f(node.err("ENOTFOUND", "getaddrinfo", { hostname: name }, `getaddrinfo ENOTFOUND ${name}`)),
        );
      };
      const { Promise } = node.realm;
      return {
        lookup,
        promises: {
          lookup: (name) =>
            new Promise((ok, no) => lookup(name, (e, address) => (e ? no(e) : ok({ address, family: 4 })))),
        },
      };
    },
    "child_process": (node) => {
      const run = (cmd) => node.o.exec(cmd);
      const bad = (cmd, r) =>
        Object.assign(new Error(`Command failed: ${cmd}\n${r.stderr}`), {
          code: r.code,
          status: r.code,
          killed: false,
          signal: null,
          cmd,
          stdout: r.stdout,
          stderr: r.stderr,
        });
      const text = (t, how) => (how && how.encoding && how.encoding !== "buffer" ? t : Buffer.from(t));
      const later = (cmd, how, cb) => {
        const f = [how, cb].find((x) => typeof x === "function");
        const r = run(cmd);
        node.realm.globals.setImmediate(() => f && f(r.code ? bad(cmd, r) : null, r.stdout, r.stderr));
        return Object.assign(new EventEmitter(), {
          pid: node.o.pid + 7,
          stdout: node.readable(r.stdout),
          stderr: node.readable(r.stderr),
        });
      };
      const line = (f, a = []) =>
        [f]
          .concat(a)
          .map((x) => (/^[\w./:=@-]+$/.test(x) ? x : `'${String(x).replace(/'/g, "'\\''")}'`))
          .join(" ");
      const sync = (cmd, how) => {
        const r = run(cmd);
        if (r.stderr && !(how && how.stdio)) node.o.err(r.stderr);
        if (r.code) throw bad(cmd, r);
        if (how && how.stdio === "inherit") {
          node.o.out(r.stdout);
          return null;
        }
        return text(r.stdout, how);
      };
      const promise = (cmd) =>
        new node.realm.Promise((ok, no) => {
          const r = run(cmd);
          if (r.code) no(bad(cmd, r));
          else ok({ stdout: r.stdout, stderr: r.stderr });
        });
      return {
        exec: Object.assign((cmd, how, cb) => later(cmd, how, cb), { promise }),
        execFile: Object.assign((f, a, how, cb) => later(line(f, a), how, cb), {
          promise: (f, a) => promise(line(f, a)),
        }),
        execSync: sync,
        execFileSync: (f, a, how) => sync(line(f, Array.isArray(a) ? a : []), how),
        spawnSync: (f, a, how) => {
          const r = run(line(f, a));
          return { status: r.code, stdout: text(r.stdout, how), stderr: text(r.stderr, how), signal: null };
        },
        spawn: (f, a, how) => {
          const r = run(line(f, a));
          if (how && how.stdio === "inherit") {
            node.o.out(r.stdout);
            node.o.err(r.stderr);
          }
          const c = Object.assign(new EventEmitter(), {
            pid: node.o.pid + 7,
            stdout: node.readable(r.stdout),
            stderr: node.readable(r.stderr),
            kill: () => true,
          });
          node.realm.globals.setImmediate(() => {
            c.emit("exit", r.code, null);
            c.emit("close", r.code, null);
          });
          return c;
        },
      };
    },
    "http": (node) => httpOf(node, "http:"),
    "https": (node) => httpOf(node, "https:"),
    "stream": (node) => ({
      Readable: { from: (list) => node.readable([...list].join("")) },
      pipeline: (a, b, cb) => (a.pipe(b), node.realm.ticks.push(() => cb && cb())),
    }),
    "module": (node) => ({ createRequire: (u) => (n) => node.load(n, { name: String(u).replace(/^file:\/\//, "") }) }),
    "perf_hooks": (node) => ({ performance: node.realm.globals.performance }),
    "cluster": () => ({
      isMaster: true,
      isPrimary: true,
      isWorker: false,
      fork: () => new EventEmitter(),
      on: () => undefined,
    }),
    "string_decoder": () => ({
      StringDecoder: class {
        write(b) {
          return Buffer.from(b).toString();
        }
        end(b) {
          return b ? Buffer.from(b).toString() : "";
        }
      },
    }),
    "tty": (node) => ({ isatty: () => !!node.o.tty }),
  };
  function httpOf(node, protocol) {
    const request = (a, b, c) => {
      const cb = [a, b, c].find((x) => typeof x === "function");
      const o = Object.assign(
        {},
        typeof a === "string" || a instanceof URL ? { url: String(a) } : a,
        typeof b === "object" ? b : {},
      );
      const url =
        o.url ||
        `${o.protocol || protocol}//${o.hostname || (o.host || "localhost").replace(/:\d+$/, "")}${o.port ? `:${o.port}` : ""}${o.path || "/"}`;
      const q = new EventEmitter();
      if (cb) q.on("response", cb);
      let body = "";
      const headers = Object.assign({}, o.headers);
      hide(q, {
        write: (t) => ((body += t), true),
        setHeader: (k, v) => void (headers[k] = v),
        setTimeout: () => q,
        destroy: () => q,
        end: (t) => {
          if (t !== undefined) body += t;
          node.held = (node.held || 0) + 1;
          node.realm.globals.setImmediate(() => {
            node.held--;
            const r = node.ask(url, { method: o.method || "GET", headers, body });
            if (r.error) {
              hide(r.error, { head: "node:events:497\n      throw er; // Unhandled 'error' event\n      ^\n" });
              if (!q.listenerCount("error"))
                r.error.stack += `\nEmitted 'error' event on ClientRequest instance at:\n    at Socket.socketErrorListener (node:_http_client:500:9)\n    at Socket.emit (node:events:518:28)\n    at emitErrorNT (node:internal/streams/destroy:169:8)\n    at emitErrorCloseNT (node:internal/streams/destroy:128:3)\n    at process.processTicksAndRejections (node:internal/process/task_queues:82:21)`;
              return void q.emit("error", r.error);
            }
            q.emit(
              "response",
              Object.assign(node.readable(r.body), {
                statusCode: r.status,
                statusMessage: STATUS[r.status] || "",
                headers: r.headers,
              }),
            );
          });
          return q;
        },
      });
      return q;
    };
    return {
      createServer: (a, b) => node.server(a, b),
      Server: node.Server,
      request,
      get: (a, b, c) => {
        const q = request(a, b, c);
        q.end();
        return q;
      },
      STATUS_CODES: STATUS,
      METHODS: ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"],
      Agent: class Agent {},
    };
  }

  /* ================================================================ packages from npm */
  const TYPES = () => IG.nginx.TYPES;
  const HTTP_FRAMES = [
    "Layer.handle [as handle_request] (/app/node_modules/express/lib/router/layer.js:95:5)",
    "next (/app/node_modules/express/lib/router/route.js:149:13)",
    "Route.dispatch (/app/node_modules/express/lib/router/route.js:119:3)",
    "Layer.handle [as handle_request] (/app/node_modules/express/lib/router/layer.js:95:5)",
    "/app/node_modules/express/lib/router/index.js:284:15",
    "Function.process_params (/app/node_modules/express/lib/router/index.js:346:12)",
    "next (/app/node_modules/express/lib/router/index.js:280:10)",
  ];
  const page = (text) =>
    `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>${U.escapeHtml(text).replace(/\n/g, "<br>").replace(/ {2}/g, " &nbsp;")}</pre>\n</body>\n</html>\n`;
  function expressOf(node) {
    const { realm, o } = node;
    const home = (node.find("express", node.main && node.main.name ? node.main : null).path || "").replace(
      /\/express(\/[^/]*)?$/,
      "",
    );
    const mine = (list) => list.map((l) => l.replace("/app/node_modules", home || "/app/node_modules"));
    const frames = () => mine(HTTP_FRAMES);
    /** /users/:id → {re, names}; whole = the path must end there. */
    const compile = (path, whole) => {
      if (path instanceof RegExp) return { re: path, names: [] };
      const names = [];
      const text = String(path)
        .replace(/\/$/, "")
        .replace(/[.+^$|[\]\\]/g, "\\$&")
        .replace(/\*/g, () => (names.push(names.length), "(.*)"))
        .replace(
          /\/:(\w+)(?:\(([^)]*)\))?(\?)?/g,
          (m, n, re, or) => (names.push(n), or ? `(?:/(${re || "[^/]+"}))?` : `/(${re || "[^/]+"})`),
        );
      return { re: new RegExp(`^${text}${whole ? "/?$" : "(?=/|$)"}`, "i"), names };
    };
    const at = (d) => VFS.norm(d, o.cwd());
    const own = (f) => (f && f.stack0 ? f : f);
    function router() {
      const stack = [];
      /** @type {any} */
      const r = (req, res, next) => r.run(req, res, next);
      const add = (method, path, list, whole) => {
        for (const f of list.flat(Infinity)) {
          if (typeof f !== "function")
            throw new TypeError(
              method
                ? `Route.${method.toLowerCase()}() requires a callback function but got a [object ${f === undefined ? "Undefined" : f === null ? "Null" : className(f)}]`
                : `Router.use() requires a middleware function but got a ${f === undefined ? "undefined" : className(Object(f))}`,
            );
          const paths = [].concat(path);
          stack.push({ method, tests: paths.map((p) => compile(p, whole)), f: own(f), whole, path });
        }
      };
      for (const m of ["get", "post", "put", "delete", "patch", "options", "head"])
        r[m] = (path, ...list) => {
          if (m === "get" && !list.length) return r.settings && r.settings[path];
          add(m.toUpperCase(), path, list, true);
          return r;
        };
      Object.assign(r, {
        all: (path, ...list) => (add("ALL", path, list, true), r),
        use: (...a) => {
          const path =
            typeof a[0] === "string" || a[0] instanceof RegExp || (Array.isArray(a[0]) && typeof a[0][0] === "string")
              ? a.shift()
              : "/";
          add(null, path, a, false);
          return r;
        },
        route: (path) => {
          const one = {};
          for (const m of ["get", "post", "put", "delete", "patch", "all"])
            one[m] = (...list) => (r[m](path, ...list), one);
          return one;
        },
        param: () => r,
        stack,
        run: (req, res, done) => {
          const base = req.baseUrl || "";
          const url0 = req.url;
          let i = 0;
          const next = (err) => {
            Object.assign(req, { baseUrl: base, url: url0 });
            hide(req, { path: url0.split("?")[0] });
            if (err === "router" || err === "route") return next();
            while (i < stack.length) {
              const l = stack[i++];
              const path = url0.split("?")[0];
              if (
                l.method &&
                l.method !== "ALL" &&
                l.method !== req.method &&
                !(l.method === "GET" && req.method === "HEAD")
              )
                continue;
              if ((l.f.length === 4) !== !!err && !l.f.run) continue;
              if (err && l.f.run) continue;
              const hit = l.tests.map((t) => [t, t.re.exec(path)]).find((x) => x[1]);
              if (!hit) continue;
              const [t, m] = hit;
              req.params = Object.assign(
                {},
                l.f.run || l.whole ? {} : req.params,
                Object.fromEntries(
                  t.names.map((n, j) => [n, m[j + 1] === undefined ? undefined : decodeURIComponent(m[j + 1])]),
                ),
              );
              if (!l.whole) {
                const cut = m[0].replace(/\/$/, "");
                req.baseUrl = base + cut;
                req.url = url0.slice(cut.length) || "/";
                if (!req.url.startsWith("/")) req.url = `/${req.url}`;
                hide(req, { path: req.url.split("?")[0] });
              } else req.route = { path: l.path };
              realm.frames.push({ node: frames() });
              try {
                return void (err ? l.f(err, req, res, next) : l.f(req, res, next));
              } catch (e) {
                if (e instanceof Endless || e instanceof Exit) throw e;
                realm.mark(e);
                return next(e || new Error("undefined"));
              } finally {
                realm.frames.pop();
              }
            }
            return done(err);
          };
          next(req.failed);
        },
      });
      return r;
    }
    const last = (req, res) => (err) => {
      if (res.headersSent) return;
      const status = err ? err.status || err.statusCode || (res.statusCode >= 400 ? res.statusCode : 500) : 404;
      if (err && o.env.NODE_ENV !== "test") o.err(`${err instanceof Error ? err.stack : inspect(err)}\n`);
      const text = err
        ? o.env.NODE_ENV === "production"
          ? STATUS[status] || "Error"
          : err instanceof Error
            ? err.stack
            : typeof err === "string"
              ? err
              : inspect(err)
        : `Cannot ${req.method} ${req.originalUrl.split("?")[0]}`;
      res.statusCode = status;
      for (const [k, v] of [
        ["Content-Security-Policy", "default-src 'none'"],
        ["X-Content-Type-Options", "nosniff"],
        ["Content-Type", "text/html; charset=utf-8"],
      ])
        res.setHeader(k, v);
      const body = page(text);
      res.setHeader("Content-Length", Buffer.byteLength(body));
      res.end(req.method === "HEAD" ? undefined : body);
    };
    const etag = (t) =>
      `W/"${Buffer.byteLength(t).toString(16)}-${Buffer.from(IG.hash.sha1(t), "hex").toString("base64").slice(0, 27)}"`;
    const dress = (app, req, res) => {
      const url = req.url;
      const query = {};
      for (const [k, v] of IG.util.query(url.split("?")[1] || "")) query[k] = k in query ? [].concat(query[k], v) : v;
      Object.assign(req, { baseUrl: "", originalUrl: url, params: {}, query });
      const header = (k) => req.headers[k.toLowerCase()];
      hide(req, {
        app,
        get: header,
        header,
        is: (t) => (header("content-type") || "").includes(t),
        accepts: (...t) => t.flat()[0],
        protocol: "http",
        secure: false,
        xhr: false,
        hostname: (header("host") || "").replace(/:\d+$/, ""),
        ip:
          app.settings["trust proxy"] && header("x-forwarded-for")
            ? header("x-forwarded-for").split(",")[0].trim()
            : req.socket.remoteAddress,
        ips: [],
      });
      const typed = (t) => {
        if (!/\//.test(t))
          t =
            TYPES()[t.replace(/^\./, "")] ||
            (t === "json"
              ? "application/json"
              : t === "text"
                ? "text/plain"
                : t === "html"
                  ? "text/html"
                  : "application/octet-stream");
        if (/^text\/|json|javascript/.test(t) && !/charset/.test(t)) t += "; charset=utf-8";
        res.setHeader("Content-Type", t);
        return res;
      };
      const set = (k, v) => {
        if (typeof k === "object") for (const [a, b] of Object.entries(k)) set(a, b);
        else if (/^content-type$/i.test(k)) typed(String(v));
        else res.setHeader(k, Array.isArray(v) ? v : String(v));
        return res;
      };
      const send = (body) => {
        let text = body;
        if (typeof body === "string") {
          if (!res.getHeader("Content-Type")) typed("html");
        } else if (body instanceof Uint8Array) {
          if (!res.getHeader("Content-Type")) typed("application/octet-stream");
          text = Buffer.from(body).toString();
        } else if (
          typeof body === "number" ||
          typeof body === "boolean" ||
          (body && typeof body === "object") ||
          body === null
        ) {
          if (body === null) text = "";
          else return json(body);
        } else text = "";
        if (text !== undefined) res.setHeader("Content-Length", Buffer.byteLength(text));
        if (text && !res.getHeader("ETag") && /^(GET|HEAD)$/.test(req.method)) res.setHeader("ETag", etag(text));
        else if (text && !res.getHeader("ETag")) res.setHeader("ETag", etag(text));
        if (req.method === "GET" && header("if-none-match") && header("if-none-match") === res.getHeader("ETag")) {
          res.statusCode = 304;
          for (const k of ["Content-Type", "Content-Length"]) res.removeHeader(k);
          text = "";
        }
        res.end(req.method === "HEAD" ? undefined : text);
        return res;
      };
      const json = (v) => {
        const text = JSON.stringify(v, null, app.settings["json spaces"]);
        if (!res.getHeader("Content-Type")) typed("application/json");
        return send(text === undefined ? "" : text);
      };
      const file = (p, cb) => {
        if (!o.host.vfs.isFile(p) || !o.sh.canRead(p)) {
          const e = Object.assign(new Error(`ENOENT: no such file or directory, stat '${p}'`), {
            errno: -2,
            code: "ENOENT",
            syscall: "stat",
            path: p,
            expose: false,
            statusCode: 404,
            status: 404,
          });
          if (cb) return void cb(e);
          return void last(req, res)(e);
        }
        const text = o.host.vfs.read(p);
        const n = o.host.vfs.node(p);
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Cache-Control", "public, max-age=0");
        res.setHeader("Last-Modified", new Date(n.mtime || 0).toUTCString());
        res.setHeader("ETag", `W/"${Buffer.byteLength(text).toString(16)}-${Math.floor(n.mtime || 0).toString(16)}"`);
        if (!res.getHeader("Content-Type")) {
          const type = TYPES()[p.split(".").pop()] || "application/octet-stream";
          res.setHeader(
            "Content-Type",
            /^text\/|json|javascript/.test(type) ? `${type.replace(/;.*/, "")}; charset=UTF-8` : type,
          );
        }
        send(text);
      };
      hide(res, {
        app,
        locals: {},
        status: (c) => ((res.statusCode = c), res),
        sendStatus: (c) => {
          res.statusCode = c;
          typed("txt");
          return send(STATUS[c] || String(c));
        },
        set,
        header: set,
        get: (k) => res.getHeader(k),
        type: typed,
        contentType: typed,
        send,
        json,
        jsonp: json,
        append: (k, v) => (res.appendHeader(k, v), res),
        vary: (k) => (res.setHeader("Vary", k), res),
        location: (u) => (res.setHeader("Location", u), res),
        redirect: (a, b) => {
          const [code, to] = typeof a === "number" ? [a, b] : [b || 302, a];
          res.statusCode = code;
          res.setHeader("Location", to);
          res.setHeader("Vary", "Accept");
          typed("text/plain");
          const text = `${STATUS[code]}. Redirecting to ${to}`;
          res.setHeader("Content-Length", Buffer.byteLength(text));
          res.end(text);
        },
        cookie: (k, v, how = {}) => {
          const age = how.maxAge === undefined ? "" : `Max-Age=${Math.floor(how.maxAge / 1000)}; `;
          const until = how.maxAge === undefined ? "" : `; Expires=${new Date(o.now() + how.maxAge).toUTCString()}`;
          res.appendHeader(
            "Set-Cookie",
            `${k}=${encodeURIComponent(typeof v === "object" ? `j:${JSON.stringify(v)}` : v)}; ${age}Path=${how.path || "/"}${until}${how.httpOnly ? "; HttpOnly" : ""}${how.secure ? "; Secure" : ""}${how.sameSite ? `; SameSite=${how.sameSite}` : ""}`,
          );
          return res;
        },
        clearCookie: (k) => (
          res.appendHeader("Set-Cookie", `${k}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT`),
          res
        ),
        sendFile: (p, how, cb) => {
          const root = how && how.root;
          if (!root && !String(p).startsWith("/"))
            throw new TypeError("path must be absolute or specify root to res.sendFile");
          return file(VFS.norm(p, root ? at(root) : "/"), typeof how === "function" ? how : cb);
        },
        download: (p, name) => {
          res.setHeader("Content-Disposition", `attachment; filename="${name || VFS.base(p)}"`);
          return file(at(p));
        },
        format: (map) => (Object.values(map)[0](req, res), res),
      });
    };
    const express = () => {
      /** @type {any} */
      const app = (req, res, next) => {
        if (!res.req || !res.send) dress(app, req, res);
        if (app.settings["x-powered-by"] && !res.headersSent) res.setHeader("X-Powered-By", "Express");
        app.run(req, res, next || last(req, res));
      };
      const r = router();
      Object.assign(app, r, { settings: { "x-powered-by": true, "env": o.env.NODE_ENV || "development" }, locals: {} });
      const back =
        (f) =>
        (...a) => {
          const v = f(...a);
          return v === r ? app : v;
        };
      for (const [k, f] of Object.entries(r)) if (typeof f === "function" && k !== "run") app[k] = back(f);
      Object.assign(app, {
        get: (path, ...list) => (list.length ? back(r.get)(path, ...list) : app.settings[path]),
        set: (k, v) => ((app.settings[k] = v), app),
        enable: (k) => app.set(k, true),
        disable: (k) => app.set(k, false),
        enabled: (k) => !!app.settings[k],
        engine: () => app,
        listen: (...a) => node.server(app).listen(...a),
      });
      return app;
    };
    const reader = (test, make) => (how) => (req, res, next) => {
      if (req.body === undefined) req.body = {};
      const type = req.headers["content-type"] || "";
      if (req.seenBody || !test(type, how || {}) || !req.headers["content-length"]) return next();
      const text = rawOf(req);
      req.seenBody = true;
      try {
        req.body = make(text);
      } catch (e) {
        realm.marked.add(e);
        hide(e, {
          stack: `${e.name}: ${e.message}${mine([
            "JSON.parse (<anonymous>)",
            "parse (/app/node_modules/body-parser/lib/types/json.js:92:19)",
            "/app/node_modules/body-parser/lib/read.js:128:18",
            "AsyncResource.runInAsyncScope (node:async_hooks:206:9)",
            "invokeCallback (/app/node_modules/raw-body/index.js:238:16)",
            "done (/app/node_modules/raw-body/index.js:227:7)",
            "IncomingMessage.onEnd (/app/node_modules/raw-body/index.js:287:7)",
            "IncomingMessage.emit (node:events:518:28)",
            "endReadableNT (node:internal/streams/readable:1698:12)",
            "process.processTicksAndRejections (node:internal/process/task_queues:82:21)",
          ])
            .map((l) => `\n    at ${l}`)
            .join("")}`,
        });
        return next(
          Object.assign(e, { expose: true, statusCode: 400, status: 400, body: text, type: "entity.parse.failed" }),
        );
      }
      return next();
    };
    const rawOf = (req) => (req.rawBody === undefined ? "" : req.rawBody);
    const strict = (t) => {
      const v = parseJson(t);
      if (v === null || typeof v !== "object")
        throw new SyntaxError(`Unexpected token '${t.trim()[0]}', "#${t.trim().slice(1)}" is not valid JSON`);
      return v;
    };
    const pairs = (t) => {
      const out = {};
      for (const [k, v] of IG.util.query(t)) {
        const m = /^(\w+)\[(\w*)\]$/.exec(k);
        if (m) {
          if (m[2]) (out[m[1]] = out[m[1]] || {})[m[2]] = v;
          else (out[m[1]] = out[m[1]] || []).push(v);
        } else out[k] = k in out ? [].concat(out[k], v) : v;
      }
      return out;
    };
    return Object.assign(express, {
      Router: router,
      json: reader((t) => /json/.test(t), strict),
      urlencoded: reader((t) => /x-www-form-urlencoded/.test(t), pairs),
      text: reader(
        (t) => /^text\//.test(t),
        (t) => t,
      ),
      raw: reader(
        (t) => /octet-stream/.test(t),
        (t) => Buffer.from(t),
      ),
      static: (dir) => (req, res, next) => {
        if (!/^(GET|HEAD)$/.test(req.method)) return next();
        const p = VFS.norm(`.${decodeURIComponent(req.path)}`, at(dir));
        const f = o.host.vfs.isDir(p) ? VFS.norm("index.html", p) : p;
        if (!o.host.vfs.isFile(f)) return next();
        return res.sendFile(f);
      },
    });
  }
  // the body of a request for the parsers of express
  const start = Node.prototype.handle;
  Node.prototype.handle = function (server, req, src) {
    const on = server.s.heard.request;
    server.s.heard.request = on.map((f) =>
      f.raw
        ? f
        : Object.assign(
            function (q, r) {
              hide(q, { rawBody: String(q.body === undefined ? "" : Buffer.from(q.body)) });
              // the stream's own body becomes req.body only through a parser
              delete q.body;
              return f.call(this, q, r);
            },
            { raw: true, of: f },
          ),
    );
    return start.call(this, server, req, src);
  };

  /** pg: Client and Pool. */
  function pgOf(node) {
    const { o, realm } = node;
    const { Promise } = realm;
    const lit = (v) =>
      v === null || v === undefined
        ? "NULL"
        : typeof v === "number" || typeof v === "boolean"
          ? String(v)
          : `'${String(v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : v).replace(/'/g, "''")}'`;
    const DatabaseError = { DatabaseError: class extends Error {} }.DatabaseError;
    const open = (c) => {
      const cfg = Object.assign({}, typeof c === "string" ? { connectionString: c } : c);
      if (cfg.connectionString) {
        const u = new URL(cfg.connectionString);
        Object.assign(cfg, {
          user: u.username,
          password: decodeURIComponent(u.password),
          host: u.hostname,
          port: u.port,
          database: u.pathname.slice(1),
        });
      }
      const { env } = o;
      const host = cfg.host || env.PGHOST || "localhost";
      const port = Number(cfg.port || env.PGPORT || 5432);
      const user = cfg.user || env.PGUSER || o.sh.user;
      const w = o.peer(host, port);
      const later = (e) => {
        realm.marked.add(e);
        return hide(e, {
          stack: `${e.name === "DatabaseError" ? "error" : e.name}: ${e.message}\n    at ${w.why === "name" ? "GetAddrInfoReqWrap.onlookup [as oncomplete] (node:dns:109:26)" : w.why ? "TCPConnectWrap.afterConnect [as oncomplete] (node:net:1607:16)" : "Parser.parseErrorMessage (/app/node_modules/pg-protocol/dist/parser.js:283:98)"}`,
        });
      };
      if (w.why)
        return {
          error: later(
            w.why === "name"
              ? node.err("ENOTFOUND", "getaddrinfo", { hostname: host }, `getaddrinfo ENOTFOUND ${host}`)
              : w.why === "timeout"
                ? node.err(
                    "ETIMEDOUT",
                    "connect",
                    { address: w.ip || host, port },
                    `connect ETIMEDOUT ${w.ip || host}:${port}`,
                  )
                : node.err(
                    "ECONNREFUSED",
                    "connect",
                    { address: w.ip || "127.0.0.1", port },
                    `connect ECONNREFUSED ${w.ip || "127.0.0.1"}:${port}`,
                  ),
          ),
        };
      const r = o.pg({
        host,
        port: String(port),
        user,
        db: cfg.database || env.PGDATABASE || user,
        password: cfg.password || env.PGPASSWORD,
      });
      if (r.err) {
        const text = (/FATAL: {2}(.*)/.exec(r.err) || [0, r.err])[1];
        const e = /no password supplied/.test(r.err)
          ? new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string")
          : Object.assign(new DatabaseError(text), {
              length: 104,
              severity: "FATAL",
              code: /password/.test(text) ? "28P01" : /does not exist/.test(text) ? "3D000" : "57P03",
            });
        return { error: later(e) };
      }
      return { conn: r.conn, later };
    };
    const CODES = [
      [/relation .* does not exist/, "42P01", "parse_relation.c", "1449", "parserOpenTable"],
      [/column .* does not exist/, "42703", "parse_relation.c", "3722", "errorMissingColumn"],
      [/syntax error/, "42601", "scan.l", "1244", "scanner_yyerror"],
      [/duplicate key/, "23505", "nbtinsert.c", "666", "_bt_check_unique"],
      [/null value/, "23502", "execMain.c", "1987", "ExecConstraints"],
      [/foreign key/, "23503", "ri_triggers.c", "2608", "ri_ReportViolation"],
      [/already exists/, "42P07", "heap.c", "1150", "heap_create_with_catalog"],
    ];
    /** An error of the database, with the fields that the driver gives it. */
    const refusal = (text) => {
      const [message, ...more] = text.split("\n");
      const part = (k) => (more.find((l) => l.startsWith(`${k}:`)) || "").slice(k.length + 1).trim() || undefined;
      const [, code, file, line, routine] = CODES.find(([re]) => /** @type {RegExp} */ (re).test(message)) || [
        0,
        "XX000",
      ];
      const within = /(?:relation|table) "([^"]+)".* violates/.exec(message);
      const constraint = (/constraint "([^"]+)"/.exec(message) || [])[1];
      return Object.assign(new DatabaseError(message), {
        length: 88 + text.length,
        name: "error",
        severity: "ERROR",
        code,
        detail: part("DETAIL"),
        hint: part("HINT"),
        position: undefined,
        internalPosition: undefined,
        internalQuery: undefined,
        where: undefined,
        schema: within || constraint ? "public" : undefined,
        table: within ? within[1] : constraint && constraint.split("_")[0],
        column: (/^null value in column "([^"]+)"/.exec(message) || [])[1],
        dataType: undefined,
        constraint,
        file,
        line,
        routine,
      });
    };
    const query = (link, text, values) => {
      const sql = typeof text === "object" ? text.text : text;
      const args = values || (typeof text === "object" && text.values) || [];
      let out = { command: null, rowCount: null, rows: [], fields: [] };
      for (const x of IG.pg.run(
        link.conn,
        sql.replace(/\$(\d+)/g, (m, n) => lit(args[n - 1])),
      )) {
        if (x.error) throw link.later(refusal(x.error));
        const cols = (x.cols || []).map((c) => (typeof c === "string" ? c : c.name));
        const [command, ...n] = String(x.tag || (x.rows ? `SELECT ${x.rows.length}` : "")).split(" ");
        out = {
          command,
          rowCount: x.rows ? x.rows.length : n.length ? Number(n[n.length - 1]) || 0 : null,
          rows: (x.rows || []).map((r) =>
            Object.fromEntries(
              r.map((v, i) => [
                cols[i],
                /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.test(v)
                  ? new realm.globals.Date(v.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"))
                  : v,
              ]),
            ),
          ),
          fields: cols.map((name) => ({ name })),
        };
      }
      return out;
    };
    const maybe = (cb, f) => {
      const p = new Promise((ok) => {
        o.sleep(2);
        ok(f());
      });
      if (typeof cb !== "function") return p;
      p.then(
        (v) => cb(null, v),
        (e) => cb(e),
      );
      return undefined;
    };
    const Client = function Client(cfg) {
      let link = null;
      const me = Object.assign(new EventEmitter(), {
        connect: (cb) =>
          maybe(cb, () => {
            const r = open(cfg);
            if (r.error) throw r.error;
            link = r;
            node.held = (node.held || 0) + 1;
          }),
        query: (text, values, cb) => {
          const f = [values, cb].find((x) => typeof x === "function");
          return maybe(f, () => {
            if (!link) throw new Error("Client was closed and is not queryable");
            return query(link, text, Array.isArray(values) ? values : null);
          });
        },
        end: (cb) =>
          maybe(cb, () => {
            if (link) node.held--;
            link = null;
          }),
        release: () => undefined,
      });
      return me;
    };
    const Pool = function Pool(cfg) {
      let link = null;
      const get = () => {
        if (!link || link.error) link = open(cfg);
        if (link.error) throw link.error;
        return link;
      };
      const me = Object.assign(new EventEmitter(), {
        connect: (cb) =>
          maybe(cb, () => {
            get();
            return { query: me.query, release: () => undefined };
          }),
        query: (text, values, cb) => {
          const f = [values, cb].find((x) => typeof x === "function");
          return maybe(f, () => query(get(), text, Array.isArray(values) ? values : null));
        },
        end: (cb) => maybe(cb, () => undefined),
        totalCount: 1,
        idleCount: 1,
        waitingCount: 0,
      });
      return me;
    };
    return { Client, Pool, types: { setTypeParser: () => undefined } };
  }

  /** redis (createClient) and ioredis (new Redis). */
  function redisOf(node, own) {
    const { o, realm } = node;
    const { Promise } = realm;
    const make = (cfg) => {
      const c = Object.assign({}, typeof cfg === "string" ? { url: cfg } : cfg);
      if (c.url) {
        const u = new URL(c.url);
        Object.assign(c, { host: u.hostname, port: u.port, password: decodeURIComponent(u.password) || undefined });
      }
      Object.assign(c, c.socket);
      const host = c.host || "127.0.0.1";
      const port = Number(c.port || 6379);
      const state = { db: Number(c.db || c.database || 0) };
      const dead = () => {
        const w = o.peer(host, port);
        if (!w.why) return null;
        const e =
          w.why === "name"
            ? node.err("ENOTFOUND", "getaddrinfo", { hostname: host }, `getaddrinfo ENOTFOUND ${host}`)
            : node.err(
                w.why === "timeout" ? "ETIMEDOUT" : "ECONNREFUSED",
                "connect",
                { address: w.ip || "127.0.0.1", port },
                `connect ${w.why === "timeout" ? "ETIMEDOUT" : "ECONNREFUSED"} ${w.ip || "127.0.0.1"}:${port}`,
              );
        realm.marked.add(e);
        return hide(e, {
          stack: `Error: ${e.message}\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1607:16)`,
        });
      };
      const ErrorReply = { [own ? "ReplyError" : "ErrorReply"]: class extends Error {} }[
        own ? "ReplyError" : "ErrorReply"
      ];
      const ask = (words) => {
        const bad = dead();
        if (bad) throw bad;
        const { h } = o.peer(host, port);
        if (c.password && !state.password) IG.redis.call(h, ["AUTH", c.password], state);
        const r = IG.redis.call(
          h,
          words.map((w) => (w instanceof Uint8Array ? Buffer.from(w).toString() : String(w))),
          state,
        );
        if (r && r.error) throw new ErrorReply(r.error);
        return r && r.ok ? r.ok : r === undefined ? null : r;
      };
      const me = new EventEmitter();
      const base = Object.assign(me, {
        isOpen: false,
        isReady: false,
        connect: () => {
          const e = dead();
          if (e) {
            // the client tries again for ever; without on("error") the program ends
            if (!me.listenerCount("error")) return Promise.reject(e);
            me.emit("error", e);
            node.held = (node.held || 0) + 1;
            return new Promise(() => {});
          }
          Object.assign(me, { isOpen: true, isReady: true });
          node.held = (node.held || 0) + 1;
          me.emit("connect");
          me.emit("ready");
          return Promise.resolve(me);
        },
        quit: () => {
          if (me.isOpen) node.held--;
          Object.assign(me, { isOpen: false, isReady: false });
          return Promise.resolve("OK");
        },
        sendCommand: (words) => new Promise((ok) => ok(ask(words))),
        duplicate: () => make(cfg),
      });
      base.disconnect = base.quit;
      base.close = base.quit;
      if (own) {
        node.held = (node.held || 0) + 1;
        base.isOpen = true;
        realm.ticks.push(() => {
          const e = dead();
          if (!e) return void (me.emit("connect"), me.emit("ready"));
          if (me.listenerCount("error")) me.emit("error", e);
          else o.err(`[ioredis] Unhandled error event: ${e.stack}\n`);
        });
      }
      const known = new Set(IG.redis.commands());
      const wordsOf = (k, args) => {
        const words = [k.toUpperCase()];
        for (const a of args)
          if (Array.isArray(a)) words.push(...a.flat());
          else if (a && typeof a === "object" && !(a instanceof Uint8Array)) {
            const opt = { EX: 1, PX: 1, NX: 0, XX: 0, KEEPTTL: 0 };
            if (k === "zAdd") words.push(a.score, a.value);
            else for (const [x, y] of Object.entries(a)) words.push(x, ...(opt[x] === 0 ? [] : [y]));
          } else words.push(a);
        return words;
      };
      const shaped = (k, r) =>
        /^hgetall$/i.test(k) && Array.isArray(r)
          ? Object.fromEntries(Array.from({ length: r.length / 2 }, (_, i) => [r[2 * i], r[2 * i + 1]]))
          : r;
      /** Several commands in one go: multi().set(…).get(…).exec(). */
      base.multi = base.pipeline = () => {
        const list = [];
        const chain = new Proxy(
          {
            exec: () =>
              new Promise((ok) => {
                const all = list.map(([k, words]) => shaped(k, ask(words)));
                ok(own ? all.map((v) => [null, v]) : all);
              }),
          },
          {
            get: (t, k) =>
              k in t || typeof k !== "string" || !known.has(k.toLowerCase())
                ? t[k]
                : (...args) => (list.push([k, wordsOf(k, args)]), chain),
          },
        );
        return chain;
      };
      return new Proxy(base, {
        get: (t, k) => {
          if (k in t || typeof k !== "string" || !known.has(k.toLowerCase())) return t[k];
          return (...args) => {
            const cb = typeof args[args.length - 1] === "function" ? args.pop() : null;
            const words = wordsOf(k, args);
            const p = new Promise((ok, no) => {
              if (!own && !t.isOpen) return no(new (class ClientClosedError extends Error {})("The client is closed"));
              o.sleep(1);
              return ok(shaped(k, ask(words)));
            });
            if (cb)
              p.then(
                (v) => cb(null, v),
                (e) => cb(e),
              );
            return p;
          };
        },
      });
    };
    if (!own) return { createClient: make };
    const Redis = function Redis(a, b, c) {
      return make(
        typeof a === "number" || /^\d+$/.test(a || "")
          ? Object.assign({ port: a, host: typeof b === "string" ? b : undefined }, typeof b === "object" ? b : c)
          : a,
      );
    };
    return Object.assign(Redis, { Redis, default: Redis });
  }
  const morganOf = (node) => (style) => (req, res, next) => {
    const { o } = node;
    const from = o.now();
    res.on("finish", () => {
      const ip = req.ip || req.socket.remoteAddress;
      const size = res.getHeader("Content-Length") || "-";
      const url = req.originalUrl || req.url;
      const ms = (o.now() - from + 1.312).toFixed(3);
      const agent = `"-" "${req.headers["user-agent"] || "-"}"`;
      o.out(
        style === "combined" || style === "common"
          ? `${ip} - - [${IG.strftime("%d/%b/%Y:%T +0000", o.now())}] "${req.method} ${url} HTTP/1.1" ${res.statusCode} ${size}${style === "combined" ? ` ${agent}` : ""}\n`
          : `${req.method} ${url} ${res.statusCode} ${style === "tiny" ? `${size} - ${ms} ms` : `${ms} ms - ${size}`}\n`,
      );
    });
    next();
  };
  const axiosOf = (node) => {
    const { Promise } = node.realm;
    const AxiosError = { AxiosError: class extends Error {} }.AxiosError;
    const ask = (cfg) =>
      new Promise((ok, no) => {
        const u = new URL(
          `${cfg.baseURL && !/^https?:/.test(cfg.url) ? cfg.baseURL.replace(/\/$/, "") : ""}${cfg.url}`,
        );
        for (const [k, v] of Object.entries(cfg.params || {})) u.searchParams.append(k, v);
        const isJson = cfg.data && typeof cfg.data === "object";
        const headers = Object.assign(
          { "User-Agent": "axios/1.7.9" },
          isJson ? { "Content-Type": "application/json" } : {},
          cfg.headers,
        );
        const r = node.ask(u.href, {
          method: (cfg.method || "get").toUpperCase(),
          headers,
          body: isJson ? JSON.stringify(cfg.data) : cfg.data,
        });
        if (r.error) return no(Object.assign(r.error, { isAxiosError: true }));
        let data = r.body;
        try {
          data = JSON.parse(r.body);
        } catch {
          /* no JSON: text */
        }
        const response = {
          data,
          status: r.status,
          statusText: STATUS[r.status] || "",
          headers: r.headers,
          config: cfg,
        };
        if (r.status >= 200 && r.status < 300) return ok(response);
        return no(
          Object.assign(new AxiosError(`Request failed with status code ${r.status}`), {
            code: r.status >= 500 ? "ERR_BAD_RESPONSE" : "ERR_BAD_REQUEST",
            status: r.status,
            response,
          }),
        );
      });
    const make = (base) => {
      /** @type {any} */
      const f = (a, b) => ask(Object.assign({}, base, typeof a === "string" ? { url: a } : a, b));
      for (const m of ["get", "delete", "head"]) f[m] = (url, c) => f(Object.assign({ url, method: m }, c));
      for (const m of ["post", "put", "patch"]) f[m] = (url, data, c) => f(Object.assign({ url, method: m, data }, c));
      return Object.assign(f, {
        create: (c) => make(Object.assign({}, base, c)),
        isAxiosError: (e) => !!(e && (e.isAxiosError || e instanceof AxiosError)),
      });
    };
    const axios = make({});
    axios.default = axios;
    return axios;
  };
  const PACKAGES = {
    "express": expressOf,
    "body-parser": (node) => {
      const { json, urlencoded, text, raw: raw1 } = node.library("express");
      return { json, urlencoded, text, raw: raw1 };
    },
    "cors": () => (how) => (req, res, next) => {
      res.setHeader("Access-Control-Allow-Origin", (how && typeof how.origin === "string" && how.origin) || "*");
      if (req.method !== "OPTIONS") return next();
      res.statusCode = 204;
      return res.end();
    },
    "cookie-parser": () => () => (req, res, next) => {
      req.cookies = Object.fromEntries(
        (req.headers.cookie || "")
          .split(/;\s*/)
          .filter((x) => x.includes("="))
          .map((x) => [x.slice(0, x.indexOf("=")), decodeURIComponent(x.slice(x.indexOf("=") + 1))]),
      );
      next();
    },
    "helmet": () => () => (req, res, next) => {
      for (const [k, v] of [
        ["X-Content-Type-Options", "nosniff"],
        ["X-Frame-Options", "SAMEORIGIN"],
        ["Referrer-Policy", "no-referrer"],
      ])
        res.setHeader(k, v);
      res.removeHeader("X-Powered-By");
      next();
    },
    "compression": () => () => (req, res, next) => next(),
    "morgan": morganOf,
    "dotenv": (node) => {
      const config = (how = {}) => {
        const p = VFS.norm(how.path || ".env", node.o.cwd());
        const text = node.o.host.vfs.read(p);
        if (!text && !node.o.host.vfs.isFile(p))
          return { error: node.err("ENOENT", "open", { path: p }, `ENOENT: no such file or directory, open '${p}'`) };
        const parsed = {};
        for (const l of text.split("\n")) {
          const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*?)\s*$/.exec(l);
          if (m)
            parsed[m[1]] = /^["'`]/.test(m[2]) ? m[2].replace(/^(["'`])(.*)\1.*$/, "$2") : m[2].replace(/\s+#.*$/, "");
        }
        for (const [k, v] of Object.entries(parsed))
          if (node.process.env[k] === undefined || how.override) node.process.env[k] = v;
        return { parsed };
      };
      return { config };
    },
    "dotenv/config": (node) => node.library("dotenv").config(),
    "pg": pgOf,
    "redis": (node) => redisOf(node, false),
    "ioredis": (node) => redisOf(node, true),
    "axios": axiosOf,
    "node-fetch": (node) => Object.assign((u, how) => node.fetch(u, how), { default: (u, how) => node.fetch(u, how) }),
    "uuid": (node) => ({ v4: () => node.builtin("crypto").randomUUID() }),
    "nanoid": (node) => ({
      nanoid: (n = 21) => node.builtin("crypto").randomBytes(n).toString("base64url").slice(0, n),
    }),
    "ms": () => (t) => {
      const m = /^(\d+)\s*(ms|s|m|h|d)?$/.exec(String(t));
      return m ? Number(m[1]) * { ms: 1, s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2] || "ms"] : undefined;
    },
  };
  // the entry file of an installed package: what it does is in PACKAGES
  const STUB = "'use strict';\n";

  Object.assign(Node, {
    inspect,
    format,
    STUB,
    Buffer,
    jsonError,
    isStub: (t) => /^#!\/usr\/bin\/env node\nrequire\('/.test(t || ""),
  });
  IG.Node = Node;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
