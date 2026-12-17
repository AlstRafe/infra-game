/* Terraform: an HCL subset (resource / variable / locals / output / provider / terraform blocks,
 * ${} interpolation, references, a few functions), init + lock file, plan with drift detection,
 * apply / destroy against the simulated AWS account and the local file system, terraform.tfstate. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const VFS = IG.VFS;
  const C = (IG.commands = IG.commands || {});
  const ok = (out) => ({ out, code: 0 });
  const fail = (out, code = 1) => ({ out, code, err: true });
  const UNKNOWN = { unknown: true };
  const isUnknown = (v) => v === UNKNOWN || (v && v.unknown === true);
  const VERSION = "1.9.8";
  const PROVIDERS = {
    aws: { source: "hashicorp/aws", version: "5.82.2", constraint: "~> 5.0" },
    local: { source: "hashicorp/local", version: "2.5.2", constraint: "" },
  };

  /* ================================================================ HCL */
  class HclError extends Error {
    constructor(summary, detail, file, line) {
      super(summary);
      this.summary = summary;
      this.detail = detail || "";
      this.file = file;
      this.line = line;
    }
  }
  function lex(src, file) {
    const t = [];
    let i = 0,
      line = 1;
    const push = (type, value) => t.push({ type, value, line });
    while (i < src.length) {
      const c = src[i];
      if (c === "\n") {
        push("nl");
        line++;
        i++;
        continue;
      }
      if (/\s/.test(c)) {
        i++;
        continue;
      }
      if (c === "#" || (c === "/" && src[i + 1] === "/")) {
        while (i < src.length && src[i] !== "\n") i++;
        continue;
      }
      if (c === "/" && src[i + 1] === "*") {
        const e = src.indexOf("*/", i + 2);
        const chunk = src.slice(i, e < 0 ? src.length : e + 2);
        line += (chunk.match(/\n/g) || []).length;
        i += chunk.length;
        continue;
      }
      if (c === "<" && src[i + 1] === "<") {
        const m = /^<<(-?)([A-Z_]+)\n/.exec(src.slice(i));
        if (m) {
          const end = new RegExp("\\n\\s*" + m[2] + "(?=\\s*\\n|$)").exec(src.slice(i + m[0].length - 1));
          if (!end) throw new HclError("Unterminated template string", "", file, line);
          let body = src.slice(i + m[0].length, i + m[0].length - 1 + end.index + 1);
          if (m[1]) {
            const ind = Math.min(
              ...body
                .split("\n")
                .filter((l) => l.trim())
                .map((l) => l.match(/^ */)[0].length),
            );
            body = body
              .split("\n")
              .map((l) => l.slice(ind))
              .join("\n");
          }
          push("str", body);
          const used = m[0].length - 1 + end.index + end[0].length;
          line += (src.slice(i, i + used).match(/\n/g) || []).length;
          i += used;
          continue;
        }
      }
      if (c === '"') {
        let j = i + 1,
          s = "";
        let depth = 0;
        while (j < src.length && (src[j] !== '"' || depth > 0)) {
          if (src[j] === "\n" && depth === 0) throw new HclError("Unterminated template string", "", file, line);
          if (src[j] === "\\" && depth === 0) {
            const n = src[j + 1];
            s += n === "n" ? "\n" : n === "t" ? "\t" : n;
            j += 2;
            continue;
          }
          if (src[j] === "$" && src[j + 1] === "{") depth++;
          else if (src[j] === "}" && depth > 0) depth--;
          s += src[j++];
        }
        if (j >= src.length) throw new HclError("Unterminated template string", "", file, line);
        push("str", s);
        i = j + 1;
        continue;
      }
      const num = /^\d+(\.\d+)?/.exec(src.slice(i));
      if (num) {
        push("num", Number(num[0]));
        i += num[0].length;
        continue;
      }
      const id = /^[A-Za-z_][\w-]*/.exec(src.slice(i));
      if (id) {
        push("id", id[0]);
        i += id[0].length;
        continue;
      }
      const op = /^(==|!=|>=|<=|&&|\|\||=>|[{}[\]().,=:?<>!*+\-/%])/.exec(src.slice(i));
      if (op) {
        push("p", op[0]);
        i += op[0].length;
        continue;
      }
      throw new HclError("Invalid character", `This character is not used within the language.`, file, line);
    }
    push("eof");
    return t;
  }
  function parse(src, file) {
    const t = lex(src, file);
    let p = 0;
    const peek = () => t[p];
    const skipNl = () => {
      while (t[p].type === "nl") p++;
    };
    const expect = (v) => {
      skipNl();
      if (t[p].value !== v)
        throw new HclError(
          v === "}" ? "Unclosed configuration block" : "Invalid expression",
          v === "}"
            ? "There is no closing brace for this block before the end of the file. This may be caused by incorrect brace nesting elsewhere in this file."
            : `Expected "${v}".`,
          file,
          t[p].line,
        );
      return t[p++];
    };
    function body(top) {
      const b = { attrs: {}, blocks: [], line: peek().line };
      for (;;) {
        skipNl();
        const k = peek();
        if (k.type === "eof") {
          if (top) return b;
          throw new HclError(
            "Unclosed configuration block",
            "There is no closing brace for this block before the end of the file. This may be caused by incorrect brace nesting elsewhere in this file.",
            file,
            k.line,
          );
        }
        if (k.value === "}" && !top) return b;
        if (k.type !== "id")
          throw new HclError(
            "Argument or block definition required",
            "An argument or block definition is required here.",
            file,
            k.line,
          );
        p++;
        if (peek().value === "=") {
          p++;
          if (k.value in b.attrs)
            throw new HclError(
              "Attribute redefined",
              `The argument "${k.value}" was already set. Each argument may be set only once.`,
              file,
              k.line,
            );
          b.attrs[k.value] = Object.assign(expr(), { line: k.line });
          const n = peek();
          if (n.type !== "nl" && n.type !== "eof" && n.value !== "}")
            throw new HclError(
              "Missing newline after argument",
              "An argument definition must end with a newline.",
              file,
              n.line,
            );
          continue;
        }
        const labels = [];
        while (peek().type === "str" || (peek().type === "id" && peek().value !== "{")) labels.push(t[p++].value);
        if (peek().value !== "{")
          throw new HclError(
            "Invalid block definition",
            `Either a quoted string block label or an opening brace ("{") is expected here.`,
            file,
            peek().line,
          );
        p++;
        const inner = body(false);
        expect("}");
        b.blocks.push({ type: k.value, labels, body: inner, line: k.line });
      }
    }
    function expr() {
      const c = ternary();
      return c;
    }
    function ternary() {
      const cond = binary(0);
      if (peek().value === "?") {
        p++;
        const a = expr();
        expect(":");
        const b = expr();
        return { op: "?", cond, a, b };
      }
      return cond;
    }
    const PREC = [["||"], ["&&"], ["==", "!="], ["<", ">", "<=", ">="], ["+", "-"], ["*", "/", "%"]];
    function binary(l) {
      if (l >= PREC.length) return unary();
      let left = binary(l + 1);
      while (peek().type === "p" && PREC[l].includes(peek().value)) {
        const op = t[p++].value;
        left = { op, a: left, b: binary(l + 1) };
      }
      return left;
    }
    function unary() {
      if (peek().value === "!" || peek().value === "-") {
        const op = t[p++].value;
        return { op: "u" + op, a: unary() };
      }
      return postfix(primary());
    }
    function postfix(e) {
      for (;;) {
        if (peek().value === "." && t[p + 1] && (t[p + 1].type === "id" || t[p + 1].type === "num")) {
          p++;
          e = { get: e, key: String(t[p++].value) };
        } else if (peek().value === "[") {
          p++;
          skipNl();
          const k = expr();
          expect("]");
          e = { get: e, index: k };
        } else return e;
      }
    }
    function primary() {
      skipNl();
      const k = t[p++];
      if (k.type === "str") return { str: k.value, line: k.line };
      if (k.type === "num") return { lit: k.value };
      if (k.type === "id") {
        if (k.value === "true" || k.value === "false") return { lit: k.value === "true" };
        if (k.value === "null") return { lit: null };
        if (peek().value === "(") {
          p++;
          const args = [];
          skipNl();
          while (peek().value !== ")") {
            args.push(expr());
            skipNl();
            if (peek().value === ",") p++;
            skipNl();
          }
          p++;
          return { call: k.value, args, line: k.line };
        }
        return { ref: k.value, line: k.line };
      }
      if (k.value === "(") {
        const e = expr();
        expect(")");
        return e;
      }
      if (k.value === "[") {
        const items = [];
        skipNl();
        while (peek().value !== "]") {
          if (peek().type === "eof")
            throw new HclError(
              "Missing item separator",
              "Expected a comma to mark the beginning of the next item.",
              file,
              k.line,
            );
          items.push(expr());
          skipNl();
          if (peek().value === ",") p++;
          skipNl();
        }
        p++;
        return { list: items };
      }
      if (k.value === "{") {
        const items = [];
        skipNl();
        while (peek().value !== "}") {
          const key = t[p++];
          if (key.type !== "id" && key.type !== "str") throw new HclError("Invalid object key", "", file, key.line);
          skipNl();
          if (peek().value !== "=" && peek().value !== ":")
            throw new HclError(
              "Missing key/value separator",
              'Expected an equals sign ("=") to mark the beginning of the attribute value.',
              file,
              key.line,
            );
          p++;
          items.push([String(key.value), expr()]);
          skipNl();
          if (peek().value === ",") p++;
          skipNl();
        }
        p++;
        return { obj: items };
      }
      throw new HclError(
        "Invalid expression",
        "Expected the start of an expression, but found an invalid expression token.",
        file,
        k.line,
      );
    }
    return body(true);
  }

  /* ---------------------------------------------------------------- evaluation */
  const FUNCS = {
    lower: (s) => String(s).toLowerCase(),
    upper: (s) => String(s).toUpperCase(),
    join: (sep, l) => l.join(sep),
    split: (sep, s) => String(s).split(sep),
    length: (v) => (Array.isArray(v) ? v.length : U.isObj(v) ? Object.keys(v).length : String(v).length),
    tostring: (v) => String(v),
    tonumber: (v) => Number(v),
    jsonencode: (v) => JSON.stringify(v),
    concat: (...l) => [].concat(...l),
    merge: (...m) => Object.assign({}, ...m),
    toset: (l) => [...new Set(l)],
    format: (f, ...a) => {
      let i = 0;
      return String(f).replace(/%[sdv%]/g, (m) => (m === "%%" ? "%" : String(a[i++])));
    },
    replace: (s, a, b) => String(s).split(a).join(b),
    trimspace: (s) => String(s).trim(),
    min: (...n) => Math.min(...n),
    max: (...n) => Math.max(...n),
  };
  function evalExpr(e, env) {
    if ("lit" in e) return e.lit;
    if ("str" in e) return interp(e.str, env, e.line);
    if (e.list) {
      const v = e.list.map((x) => evalExpr(x, env));
      return v.some(isUnknown) ? UNKNOWN : v;
    }
    if (e.obj) {
      const o = {};
      for (const [k, x] of e.obj) o[k] = evalExpr(x, env);
      return o;
    }
    if (e.call) {
      if (e.call === "file") {
        const f = evalExpr(e.args[0], env);
        const pth = VFS.norm(String(f).replace(/^\$\{path\.module\}|^path\.module/, "."), env.dir, env.dir);
        if (!env.vfs.isFile(pth))
          throw new HclError(
            "Invalid function argument",
            `Invalid value for "path" parameter: no file exists at "${f}"; this function works only with files that are distributed as part of the configuration source code, so if this file will be created by a resource in this configuration you must instead obtain this result from an attribute of that resource.`,
            env.file,
            e.line,
          );
        return env.vfs.read(pth);
      }
      const fn = FUNCS[e.call];
      if (!fn)
        throw new HclError("Call to unknown function", `There is no function named "${e.call}".`, env.file, e.line);
      const args = e.args.map((x) => evalExpr(x, env));
      if (args.some(isUnknown)) return UNKNOWN;
      return fn(...args);
    }
    if (e.ref) return refRoot(e, env);
    if (e.get) {
      const base = evalGet(e, env);
      return base;
    }
    if (e.op === "?") {
      const c = evalExpr(e.cond, env);
      if (isUnknown(c)) return UNKNOWN;
      return evalExpr(c ? e.a : e.b, env);
    }
    if (e.op === "u!") return !evalExpr(e.a, env);
    if (e.op === "u-") return -evalExpr(e.a, env);
    const a = evalExpr(e.a, env),
      b = evalExpr(e.b, env);
    if (isUnknown(a) || isUnknown(b)) return UNKNOWN;
    switch (e.op) {
      case "==":
        return JSON.stringify(a) === JSON.stringify(b);
      case "!=":
        return JSON.stringify(a) !== JSON.stringify(b);
      case "&&":
        return a && b;
      case "||":
        return a || b;
      case "<":
        return a < b;
      case ">":
        return a > b;
      case "<=":
        return a <= b;
      case ">=":
        return a >= b;
      case "+":
        return Number(a) + Number(b);
      case "-":
        return a - b;
      case "*":
        return a * b;
      case "/":
        return a / b;
      case "%":
        return a % b;
    }
    return null;
  }
  // a.b.c chains: var.x, local.x, TYPE.NAME.attr, path.module
  function flatten(e) {
    const parts = [];
    let cur = e;
    while (cur.get) {
      parts.unshift(cur.key !== undefined ? { key: cur.key } : { index: cur.index });
      cur = cur.get;
    }
    return { root: cur, parts };
  }
  function refRoot(e, env) {
    if (e.ref === "path") return { module: ".", root: ".", cwd: "." };
    if (e.ref === "terraform") return { workspace: "default" };
    throw new HclError(
      "Invalid reference",
      `A reference to a resource type must be followed by at least one attribute access, specifying the resource name.`,
      env.file,
      e.line,
    );
  }
  function evalGet(e, env) {
    const { root, parts } = flatten(e);
    if (!root.ref) {
      let v = evalExpr(root, env);
      for (const p of parts) v = step(v, p, env);
      return v;
    }
    const keys = parts.map((p) => (p.key !== undefined ? p.key : null));
    let v;
    let rest;
    if (root.ref === "var") {
      if (!(keys[0] in env.vars))
        throw new HclError(
          "Reference to undeclared input variable",
          `An input variable with the name "${keys[0]}" has not been declared. This variable can be declared with a variable "${keys[0]}" {} block.`,
          env.file,
          root.line,
        );
      v = env.vars[keys[0]];
      rest = parts.slice(1);
    } else if (root.ref === "local") {
      if (!(keys[0] in env.locals))
        throw new HclError(
          "Reference to undeclared local value",
          `A local value with the name "${keys[0]}" has not been declared.`,
          env.file,
          root.line,
        );
      v = env.locals[keys[0]];
      rest = parts.slice(1);
    } else if (root.ref === "path") {
      v = ".";
      rest = [];
    } else {
      const addr = root.ref + "." + keys[0];
      if (!env.decl.has(addr))
        throw new HclError(
          "Reference to undeclared resource",
          `A managed resource "${root.ref}" "${keys[0]}" has not been declared in the root module.`,
          env.file,
          root.line,
        );
      env.deps && env.deps.add(addr);
      v = env.res[addr];
      if (v === undefined) return UNKNOWN;
      rest = parts.slice(1);
    }
    for (const p of rest) v = step(v, p, env);
    return v;
  }
  function step(v, p, env) {
    if (isUnknown(v)) return UNKNOWN;
    if (p.key !== undefined) {
      if (v && typeof v === "object" && p.key in v) return v[p.key];
      if (v && typeof v === "object") return UNKNOWN;
      return null;
    }
    const i = evalExpr(p.index, env);
    return v == null ? null : v[i];
  }
  function interp(s, env, line) {
    if (!s.includes("${")) return s;
    const whole = /^\$\{([\s\S]*)\}$/.exec(s);
    const parseIn = (code) => {
      const b = parse("x = " + code + "\n", env.file);
      return b.attrs.x;
    };
    if (whole && !whole[1].includes("${") && !/\}[\s\S]*\$\{/.test(s)) return evalExpr(parseIn(whole[1]), env);
    let out = "";
    let i = 0;
    while (i < s.length) {
      const j = s.indexOf("${", i);
      if (j < 0) {
        out += s.slice(i);
        break;
      }
      out += s.slice(i, j);
      let depth = 1,
        k = j + 2;
      while (k < s.length && depth) {
        if (s[k] === "{") depth++;
        if (s[k] === "}") depth--;
        k++;
      }
      const v = evalExpr(parseIn(s.slice(j + 2, k - 1)), env);
      if (isUnknown(v)) return UNKNOWN;
      out += U.isObj(v) || Array.isArray(v) ? JSON.stringify(v) : String(v ?? "");
      i = k;
    }
    void line;
    return out;
  }

  /* ---------------------------------------------------------------- configuration */
  function loadConfig(ctx, dir) {
    const files = ctx.vfs
      .children(dir)
      .filter((c) => !c.dir && /\.tf$/.test(c.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    const cfg = {
      resources: [],
      variables: {},
      locals: [],
      outputs: [],
      providers: {},
      required: {},
      files: files.map((f) => f.name),
    };
    for (const f of files) {
      const b = parse(ctx.vfs.read(f.path), f.name);
      for (const k of Object.keys(b.attrs))
        throw new HclError(
          "Unsupported argument",
          `An argument named "${k}" is not expected here.`,
          f.name,
          b.attrs[k].line,
        );
      for (const blk of b.blocks) {
        const L = blk.labels;
        const need = (n) => {
          if (L.length !== n)
            throw new HclError(
              n > L.length ? "Missing name for " + blk.type : "Extraneous label for " + blk.type,
              n > L.length
                ? `All ${blk.type} blocks must have ${n} labels (${blk.type === "resource" ? "type, name" : "name"}).`
                : `Only ${n} labels (name) are expected for ${blk.type} blocks.`,
              f.name,
              blk.line,
            );
        };
        if (blk.type === "resource") {
          need(2);
          const addr = L[0] + "." + L[1];
          if (cfg.resources.find((r) => r.addr === addr))
            throw new HclError(
              'Duplicate resource "' + L[0] + '" configuration',
              `A ${L[0]} resource named "${L[1]}" was already declared. Resource names must be unique per type in each module.`,
              f.name,
              blk.line,
            );
          if (!SCHEMA[L[0]])
            throw new HclError(
              "Invalid resource type",
              `The provider hashicorp/${L[0].split("_")[0]} does not support resource type "${L[0]}".`,
              f.name,
              blk.line,
            );
          cfg.resources.push({ type: L[0], name: L[1], addr, body: blk.body, file: f.name, line: blk.line });
        } else if (blk.type === "variable") {
          need(1);
          cfg.variables[L[0]] = blk.body;
        } else if (blk.type === "locals") cfg.locals.push([blk.body, f.name]);
        else if (blk.type === "output") {
          need(1);
          if (!blk.body.attrs.value)
            throw new HclError(
              "Missing required argument",
              `The argument "value" is required, but no definition was found.`,
              f.name,
              blk.line,
            );
          cfg.outputs.push({ name: L[0], body: blk.body, file: f.name });
        } else if (blk.type === "provider") {
          need(1);
          cfg.providers[L[0]] = blk.body;
        } else if (blk.type === "terraform") {
          for (const rp of blk.body.blocks.filter((x) => x.type === "required_providers"))
            for (const [n, e] of Object.entries(rp.body.attrs))
              cfg.required[n] = e.obj ? Object.fromEntries(e.obj.map(([k, v]) => [k, v.str])) : {};
        } else if (blk.type === "data" || blk.type === "module") {
          throw new HclError(
            `Unsupported block type`,
            `ℹ ${IG.t("このシミュレータは {0} ブロックに対応していません。", { 0: blk.type })}`,
            f.name,
            blk.line,
          );
        } else
          throw new HclError(
            "Unsupported block type",
            `Blocks of type "${blk.type}" are not expected here.`,
            f.name,
            blk.line,
          );
      }
    }
    cfg.providerNames = [...new Set(Object.keys(cfg.required).concat(cfg.resources.map((r) => r.type.split("_")[0])))];
    return cfg;
  }
  function inputVars(ctx, cfg, a, dir) {
    const vals = {};
    const files = [];
    if (ctx.vfs.isFile(dir + "/terraform.tfvars")) files.push(dir + "/terraform.tfvars");
    for (const c of ctx.vfs.children(dir)) if (!c.dir && /\.auto\.tfvars$/.test(c.name)) files.push(c.path);
    for (const f of U.list(a.flags["var-file"])) {
      const pth = ctx.resolve(f);
      if (!ctx.vfs.isFile(pth))
        throw new HclError("Failed to read variables file", `Given variables file ${f} does not exist.`);
      files.push(pth);
    }
    for (const [k, v] of Object.entries(ctx.env || {})) if (k.startsWith("TF_VAR_")) vals[k.slice(7)] = v;
    for (const f of files) {
      const b = parse(ctx.vfs.read(f), VFS.base(f));
      for (const [k, e] of Object.entries(b.attrs))
        vals[k] = evalExpr(e, { vars: {}, locals: {}, res: {}, decl: new Set(), file: VFS.base(f) });
    }
    for (const kv of U.list(a.flags.var)) {
      const eq = String(kv).indexOf("=");
      if (eq < 1)
        throw new HclError(
          "Invalid -var option",
          `The given -var option "${kv}" is not correctly specified. Must be a variable name and value separated by an equals sign, like -var="key=value".`,
        );
      const k = kv.slice(0, eq);
      if (!(k in cfg.variables))
        throw new HclError(
          "Value for undeclared variable",
          `A variable named "${k}" was assigned on the command line, but the root module does not declare a variable of that name. To use this value, add a "variable" block to the configuration.`,
        );
      vals[k] = kv.slice(eq + 1);
    }
    const out = {};
    for (const [name, body] of Object.entries(cfg.variables)) {
      if (name in vals) {
        const ty = body.attrs.type && body.attrs.type.ref;
        out[name] =
          ty === "number"
            ? Number(vals[name])
            : ty === "bool"
              ? vals[name] === true || vals[name] === "true"
              : vals[name];
      } else if (body.attrs.default)
        out[name] = evalExpr(body.attrs.default, { vars: {}, locals: {}, res: {}, decl: new Set() });
      else
        throw new HclError(
          "No value for required variable",
          `The root module input variable "${name}" is not set, and has no default value. Use a -var or -var-file command line argument to provide a value for this variable.`,
        );
    }
    return out;
  }

  /* ---------------------------------------------------------------- resource types */
  const SCHEMA = {
    local_file: {
      provider: "local",
      args: {
        filename: { force: true, req: true },
        content: { force: true },
        file_permission: { force: true, def: "0777" },
      },
      id: (c) => U.hex("sha1:" + (c.content || ""), 40),
      computed: (c) => ({ id: U.hex("sha1:" + (c.content || ""), 40) }),
      read(env, st) {
        const p = VFS.norm(st.filename, env.dir, env.dir);
        if (!env.vfs.isFile(p)) return null;
        return Object.assign({}, st, { content: env.vfs.read(p) });
      },
      create(env, c) {
        const p = VFS.norm(c.filename, env.dir, env.dir);
        const why = IG.cannotWrite(env.ctx, p);
        if (why && !(why === "No such file or directory" && env.vfs.isDir(env.dir)))
          throw new Error(`open ${c.filename}: ${why.toLowerCase()}`);
        env.vfs.mkdirp(VFS.parent(p), { owner: env.ctx.user, group: env.ctx.host.primaryGroup(env.ctx.user) });
        env.vfs.write(p, c.content || "", {
          owner: env.ctx.user,
          group: env.ctx.host.primaryGroup(env.ctx.user),
          mode: parseInt(c.file_permission || "0777", 8) & ~0o022,
        });
        return Object.assign({}, c, {
          file_permission: c.file_permission || "0777",
          id: U.hex("sha1:" + (c.content || ""), 40),
        });
      },
      destroy(env, st) {
        const p = VFS.norm(st.filename, env.dir, env.dir);
        if (env.vfs.isFile(p)) env.vfs.remove(p);
      },
    },
    aws_s3_bucket: {
      provider: "aws",
      args: {
        bucket: { force: true, req: true },
        tags: { def: null },
        force_destroy: { def: false, noDiffDefault: true },
      },
      read(env, st) {
        const b = env.A.buckets[st.bucket];
        if (!b) return null;
        return Object.assign({}, st, { tags: b.tags || st.tags || null });
      },
      create(env, c) {
        if (env.A.buckets[c.bucket])
          throw new Error(
            `creating S3 Bucket (${c.bucket}): operation error S3: CreateBucket, https response error StatusCode: 409, BucketAlreadyOwnedByYou: Your previous request to create the named bucket succeeded and you already own it.`,
          );
        if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(c.bucket))
          throw new Error(
            `validating S3 Bucket (${c.bucket}) name: only lowercase alphanumeric characters and hyphens allowed in "${c.bucket}"`,
          );
        const b = env.A.addBucket({ name: c.bucket, created: env.w.now(), tags: c.tags || null });
        void b;
        return Object.assign({}, c, {
          id: c.bucket,
          arn: `arn:aws:s3:::${c.bucket}`,
          region: env.A.region,
          bucket_domain_name: `${c.bucket}.s3.amazonaws.com`,
        });
      },
      update(env, st, c) {
        env.A.buckets[st.bucket].tags = c.tags || null;
        return Object.assign({}, st, c);
      },
      destroy(env, st) {
        const b = env.A.buckets[st.bucket];
        if (!b) return;
        if (Object.keys(b.objects || {}).length && !st.force_destroy)
          throw new Error(
            `deleting S3 Bucket (${st.bucket}): operation error S3: DeleteBucket, https response error StatusCode: 409, BucketNotEmpty: The bucket you tried to delete is not empty`,
          );
        delete env.A.buckets[st.bucket];
      },
    },
    aws_s3_bucket_public_access_block: {
      provider: "aws",
      args: {
        bucket: { force: true, req: true },
        block_public_acls: { def: false },
        block_public_policy: { def: false },
        ignore_public_acls: { def: false },
        restrict_public_buckets: { def: false },
      },
      read(env, st) {
        const b = env.A.buckets[st.bucket];
        if (!b) return null;
        return Object.assign({}, st, {
          block_public_acls: !!b.pab.BlockPublicAcls,
          block_public_policy: !!b.pab.BlockPublicPolicy,
          ignore_public_acls: !!b.pab.IgnorePublicAcls,
          restrict_public_buckets: !!b.pab.RestrictPublicBuckets,
        });
      },
      create(env, c) {
        const b = env.A.buckets[c.bucket];
        if (!b)
          throw new Error(
            `creating S3 Bucket (${c.bucket}) Public Access Block: operation error S3: PutPublicAccessBlock, https response error StatusCode: 404, NoSuchBucket: The specified bucket does not exist`,
          );
        b.pab = {
          BlockPublicAcls: !!c.block_public_acls,
          BlockPublicPolicy: !!c.block_public_policy,
          IgnorePublicAcls: !!c.ignore_public_acls,
          RestrictPublicBuckets: !!c.restrict_public_buckets,
        };
        return Object.assign({}, c, { id: c.bucket });
      },
      update(env, st, c) {
        return this.create(env, c);
      },
      destroy(env, st) {
        const b = env.A.buckets[st.bucket];
        if (b)
          b.pab = {
            BlockPublicAcls: false,
            BlockPublicPolicy: false,
            IgnorePublicAcls: false,
            RestrictPublicBuckets: false,
          };
      },
    },
    aws_security_group: {
      provider: "aws",
      args: {
        name: { force: true, req: true },
        description: { force: true, def: "Managed by Terraform" },
        vpc_id: { force: true, computedDefault: true },
        ingress: { block: true },
        egress: { block: true },
        tags: { def: null },
      },
      read(env, st) {
        const sg = env.A.sgs[st.id];
        if (!sg) return null;
        return Object.assign({}, st, { ingress: sg.ingress.map(toTfRule), tags: sg.tags || st.tags || null });
      },
      create(env, c) {
        if (Object.values(env.A.sgs).find((s) => s.name === c.name && s.vpc === (c.vpc_id || "vpc-0a1b2c3d4e5f60718")))
          throw new Error(
            `creating Security Group (${c.name}): operation error EC2: CreateSecurityGroup, https response error StatusCode: 400, api error InvalidGroup.Duplicate: The security group '${c.name}' already exists for VPC 'vpc-0a1b2c3d4e5f60718'`,
          );
        const id = "sg-0" + U.hex("sg" + c.name + env.w.now(), 16);
        env.A.addSG({
          id,
          name: c.name,
          description: c.description || "Managed by Terraform",
          ingress: (c.ingress || []).map(fromTfRule),
          tags: c.tags || null,
        });
        return Object.assign({}, c, {
          id,
          arn: env.A.arn("ec2", "security-group/" + id),
          vpc_id: "vpc-0a1b2c3d4e5f60718",
          description: c.description || "Managed by Terraform",
        });
      },
      update(env, st, c) {
        const sg = env.A.sgs[st.id];
        sg.ingress = (c.ingress || []).map(fromTfRule);
        sg.tags = c.tags || null;
        return Object.assign({}, st, c, { id: st.id, arn: st.arn, vpc_id: st.vpc_id });
      },
      destroy(env, st) {
        const used = env.A.instances.find((i) => i.state !== "terminated" && (i.sgIds || []).includes(st.id));
        if (used)
          throw new Error(
            `deleting Security Group (${st.id}): operation error EC2: DeleteSecurityGroup, https response error StatusCode: 400, api error DependencyViolation: resource ${st.id} has a dependent object`,
          );
        delete env.A.sgs[st.id];
      },
    },
    aws_instance: {
      provider: "aws",
      args: {
        ami: { force: true, req: true },
        instance_type: { req: true },
        vpc_security_group_ids: { def: [] },
        subnet_id: { force: true, computedDefault: true },
        tags: { def: null },
        associate_public_ip_address: { force: true, def: true, noDiffDefault: true },
      },
      read(env, st) {
        const i = env.A.instances.find((x) => x.id === st.id && x.state !== "terminated");
        if (!i) return null;
        return Object.assign({}, st, {
          instance_type: i.type,
          vpc_security_group_ids: (i.sgIds || []).slice().sort(),
          instance_state: i.state,
          tags: i.tags || st.tags || null,
        });
      },
      create(env, c) {
        if ((c.vpc_security_group_ids || []).some((g) => !env.A.sgs[g]))
          throw new Error(
            `creating EC2 Instance: operation error EC2: RunInstances, https response error StatusCode: 400, api error InvalidGroup.NotFound: The security group '${c.vpc_security_group_ids.find((g) => !env.A.sgs[g])}' does not exist in VPC 'vpc-0a1b2c3d4e5f60718'`,
          );
        const id = "i-0" + U.hex("ec2" + JSON.stringify(c) + env.w.now(), 16);
        const n = env.A.instances.length;
        const inst = env.A.addInstance({
          id,
          name: (c.tags && c.tags.Name) || "",
          tags: c.tags || null,
          type: c.instance_type,
          ami: c.ami,
          privateIp: `10.0.1.${100 + n}`,
          publicIp: c.associate_public_ip_address === false ? null : `203.0.113.${100 + n}`,
          sgIds: (c.vpc_security_group_ids || []).slice(),
          launched: env.w.now(),
          listen: [22],
        });
        return Object.assign({}, c, {
          id,
          arn: env.A.arn("ec2", "instance/" + id),
          private_ip: inst.privateIp,
          public_ip: inst.publicIp || "",
          public_dns: inst.publicDns,
          instance_state: "running",
          subnet_id: c.subnet_id || "subnet-0a1b2c3d4e5f00011",
          vpc_security_group_ids: (c.vpc_security_group_ids || []).slice().sort(),
        });
      },
      update(env, st, c) {
        const i = env.A.instances.find((x) => x.id === st.id);
        i.type = c.instance_type;
        i.sgIds = (c.vpc_security_group_ids || []).slice();
        i.tags = c.tags || null;
        if (c.tags && c.tags.Name) i.name = c.tags.Name;
        return Object.assign({}, st, c, {
          vpc_security_group_ids: (c.vpc_security_group_ids || []).slice().sort(),
          subnet_id: st.subnet_id,
        });
      },
      destroy(env, st) {
        const i = env.A.instances.find((x) => x.id === st.id);
        if (i) i.state = "terminated";
      },
    },
  };
  function toTfRule(r) {
    return {
      from_port: r.from,
      to_port: r.to,
      protocol: r.proto,
      cidr_blocks: r.cidrs.slice(),
      description: r.description || "",
    };
  }
  function fromTfRule(r) {
    return {
      proto: String(r.protocol),
      from: Number(r.from_port),
      to: Number(r.to_port),
      cidrs: (r.cidr_blocks || []).slice(),
      description: r.description || "",
    };
  }
  // the configured arguments of one resource (blocks become lists of objects)
  function resourceArgs(r, env) {
    const sch = SCHEMA[r.type];
    const out = {};
    const fileEnv = Object.assign({}, env, { file: r.file });
    for (const [k, e] of Object.entries(r.body.attrs)) {
      if (!sch.args[k])
        throw new HclError("Unsupported argument", `An argument named "${k}" is not expected here.`, r.file, e.line);
      if (sch.args[k].block)
        throw new HclError(
          "Unsupported argument",
          `An argument named "${k}" is not expected here. Did you mean to define a block of type "${k}"?`,
          r.file,
          e.line,
        );
      out[k] = evalExpr(e, fileEnv);
    }
    for (const b of r.body.blocks) {
      if (!sch.args[b.type] || !sch.args[b.type].block)
        throw new HclError(
          "Unsupported block type",
          `Blocks of type "${b.type}" are not expected here.`,
          r.file,
          b.line,
        );
      /** @type {Record<string, any>} */
      const o = {};
      for (const [k, e] of Object.entries(b.body.attrs)) o[k] = evalExpr(e, fileEnv);
      if (!("description" in o)) o.description = "";
      (out[b.type] = out[b.type] || []).push(o);
    }
    for (const [k, s] of Object.entries(sch.args)) {
      if (s.req && !(k in out))
        throw new HclError(
          "Missing required argument",
          `The argument "${k}" is required, but no definition was found.`,
          r.file,
          r.line,
        );
      if (!(k in out) && "def" in s) out[k] = U.clone(s.def);
      if (!(k in out) && s.block) out[k] = [];
    }
    if (out.vpc_security_group_ids && Array.isArray(out.vpc_security_group_ids))
      out.vpc_security_group_ids = out.vpc_security_group_ids.slice().sort();
    return out;
  }

  /* ---------------------------------------------------------------- state */
  function statePath(dir) {
    return dir + "/terraform.tfstate";
  }
  function readState(ctx, dir) {
    const t = ctx.vfs.read(statePath(dir));
    if (!t) return { version: 4, terraform_version: VERSION, serial: 0, lineage: "", outputs: {}, resources: [] };
    try {
      return JSON.parse(t);
    } catch {
      throw new HclError(
        "Failed to load state",
        "Failed to load state: Decoding state file failed: invalid character in JSON",
      );
    }
  }
  function stateMap(st) {
    const m = {};
    for (const r of st.resources || [])
      if (r.mode === "managed" && r.instances && r.instances[0]) m[r.type + "." + r.name] = r.instances[0].attributes;
    return m;
  }
  function writeState(ctx, dir, st, map, outputs) {
    const prev = ctx.vfs.read(statePath(dir));
    const own = { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user), mode: 0o644 };
    if (prev) ctx.vfs.write(dir + "/terraform.tfstate.backup", prev, own);
    const next = {
      version: 4,
      terraform_version: VERSION,
      serial: (st.serial || 0) + 1,
      lineage:
        st.lineage ||
        `${U.hex("lin" + dir, 8)}-${U.hex("l1" + dir, 4)}-${U.hex("l2" + dir, 4)}-${U.hex("l3" + dir, 4)}-${U.hex("l4" + dir, 12)}`,
      outputs,
      resources: Object.entries(map).map(([addr, attrs]) => {
        const [type, name] = addr.split(".");
        return {
          mode: "managed",
          type,
          name,
          provider: `provider["registry.terraform.io/${PROVIDERS[SCHEMA[type].provider].source}"]`,
          instances: [{ schema_version: 0, attributes: attrs }],
        };
      }),
    };
    ctx.vfs.write(statePath(dir), JSON.stringify(next, null, 2) + "\n", own);
    return next;
  }

  /* ---------------------------------------------------------------- plan */
  function baseEnv(ctx, dir, cfg, vars) {
    return {
      ctx,
      w: ctx.world,
      A: ctx.world.aws,
      vfs: ctx.vfs,
      dir,
      vars,
      locals: {},
      res: {},
      decl: new Set(cfg.resources.map((r) => r.addr)),
    };
  }
  function evalLocals(cfg, env) {
    const pending = [];
    for (const [b, file] of cfg.locals) for (const [k, e] of Object.entries(b.attrs)) pending.push([k, e, file]);
    for (let round = 0; round < pending.length + 1; round++)
      for (const [k, e, file] of pending)
        try {
          env.locals[k] = evalExpr(e, Object.assign({}, env, { file }));
        } catch (er) {
          if (!/undeclared local/.test(er.message)) throw er;
        }
  }
  function sameVal(a, b) {
    return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
  }
  function norm(v) {
    if (Array.isArray(v)) return v.map(norm);
    if (U.isObj(v))
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, norm(v[k])]),
      );
    if (v === "") return "";
    return v;
  }
  function refresh(env, prior) {
    const real = {};
    const drift = [];
    for (const [addr, st] of Object.entries(prior)) {
      const type = addr.split(".")[0];
      const now = SCHEMA[type] ? SCHEMA[type].read(env, st) : null;
      if (!now) drift.push({ addr, gone: true });
      else {
        real[addr] = now;
        const changed = Object.keys(now).filter((k) => !sameVal(now[k], st[k]));
        if (changed.length) drift.push({ addr, before: st, after: now, keys: changed });
      }
    }
    return { real, drift };
  }
  function makePlan(ctx, dir, cfg, vars, a) {
    const st = readState(ctx, dir);
    const prior = stateMap(st);
    const env = baseEnv(ctx, dir, cfg, vars);
    evalLocals(cfg, env);
    const refreshOff = a.flags.refresh === "false";
    const { real, drift } = refreshOff ? { real: prior, drift: [] } : refresh(env, prior);
    env.res = Object.assign({}, real);
    const replace = new Set(U.list(a.flags.replace));
    const changes = [];
    const destroyAll = !!a.flags.destroy;
    if (!destroyAll) {
      // evaluate in dependency order: unknown references stay "(known after apply)"
      for (const r of cfg.resources) {
        const desired = resourceArgs(r, env);
        const cur = real[r.addr];
        const sch = SCHEMA[r.type];
        if (!cur) {
          changes.push({ addr: r.addr, type: r.type, name: r.name, action: "create", after: desired });
          env.res[r.addr] = Object.assign({}, desired, { id: UNKNOWN, arn: UNKNOWN });
          continue;
        }
        const diffKeys = Object.keys(sch.args).filter((k) => {
          if (sch.args[k].computedDefault && !(k in r.body.attrs)) return false;
          if (sch.args[k].noDiffDefault && !(k in r.body.attrs)) return false;
          return isUnknown(desired[k]) || !sameVal(desired[k] ?? null, cur[k] ?? null);
        });
        const force = diffKeys.filter((k) => sch.args[k].force);
        if (replace.has(r.addr) || force.length) {
          changes.push({
            addr: r.addr,
            type: r.type,
            name: r.name,
            action: "replace",
            before: cur,
            after: desired,
            keys: diffKeys,
            force: replace.has(r.addr) ? ["(-replace)"] : force,
          });
          env.res[r.addr] = Object.assign({}, desired, { id: UNKNOWN, arn: UNKNOWN });
        } else if (diffKeys.length) {
          changes.push({
            addr: r.addr,
            type: r.type,
            name: r.name,
            action: "update",
            before: cur,
            after: Object.assign({}, cur, desired),
            keys: diffKeys,
          });
          env.res[r.addr] = Object.assign({}, cur, desired);
        }
      }
    }
    for (const addr of Object.keys(real))
      if (destroyAll || !cfg.resources.find((r) => r.addr === addr))
        changes.push({
          addr,
          type: addr.split(".")[0],
          name: addr.split(".")[1],
          action: "delete",
          before: real[addr],
          orphan: !destroyAll,
        });
    // outputs
    const outputs = {};
    for (const o of cfg.outputs)
      outputs[o.name] = {
        value: evalExpr(o.body.attrs.value, Object.assign({}, env, { file: o.file })),
        sensitive: !!(o.body.attrs.sensitive && o.body.attrs.sensitive.lit),
      };
    return { st, prior, real, drift, changes, outputs, env, destroy: destroyAll };
  }

  /* ---------------------------------------------------------------- rendering */
  function hv(v, ind) {
    if (isUnknown(v)) return "(known after apply)";
    if (v === null || v === undefined) return "null";
    if (typeof v === "string")
      return v.includes("\n")
        ? `<<-EOT\n${v
            .replace(/\n$/, "")
            .split("\n")
            .map((l) => " ".repeat(ind + 4) + l)
            .join("\n")}\n${" ".repeat(ind + 2)}EOT`
        : JSON.stringify(v);
    if (typeof v !== "object") return String(v);
    if (Array.isArray(v)) {
      if (!v.length) return "[]";
      if (v.every((x) => typeof x !== "object"))
        return (
          "[\n" + v.map((x) => " ".repeat(ind + 4) + hv(x, ind + 4) + ",").join("\n") + "\n" + " ".repeat(ind + 2) + "]"
        );
      return (
        "[\n" + v.map((x) => " ".repeat(ind + 4) + hv(x, ind + 4) + ",").join("\n") + "\n" + " ".repeat(ind + 2) + "]"
      );
    }
    const keys = Object.keys(v).sort();
    if (!keys.length) return "{}";
    const w = Math.max(...keys.map((k) => k.length));
    return (
      "{\n" +
      keys.map((k) => " ".repeat(ind + 4) + k.padEnd(w) + " = " + hv(v[k], ind + 4)).join("\n") +
      "\n" +
      " ".repeat(ind + 2) +
      "}"
    );
  }
  function attrLines(sign, obj, keys, ind, before) {
    const w = Math.max(0, ...keys.map((k) => k.length));
    return keys.map((k) => {
      const pad = " ".repeat(ind) + sign + " " + k.padEnd(w) + " = ";
      if (before) return pad + hv(before[k], ind) + " -> " + hv(obj[k], ind);
      return pad + hv(obj[k], ind);
    });
  }
  const PHRASE = {
    create: "will be created",
    update: "will be updated in-place",
    replace: "must be replaced",
    delete: "will be destroyed",
  };
  const SIGN = { create: "+", update: "~", replace: "-/+", delete: "-" };
  function renderChange(c) {
    const lines = [];
    lines.push(`  # ${c.addr} ${PHRASE[c.action]}`);
    if (c.orphan) lines.push(`  # (because ${c.addr} is not in configuration)`);
    lines.push(`  ${SIGN[c.action].padStart(c.action === "replace" ? 3 : 1)} resource "${c.type}" "${c.name}" {`);
    const sch = SCHEMA[c.type];
    if (c.action === "create") {
      const keys = Object.keys(c.after)
        .filter(
          (k) =>
            c.after[k] !== null &&
            !(Array.isArray(c.after[k]) && !c.after[k].length && sch.args[k] && sch.args[k].block),
        )
        .concat(["id"].filter((k) => !(k in c.after)))
        .sort();
      const obj = Object.assign({ id: UNKNOWN }, c.after);
      lines.push(...attrLines("+", obj, keys, 6));
    } else if (c.action === "delete") {
      const keys = Object.keys(c.before)
        .filter((k) => c.before[k] !== null && c.before[k] !== "")
        .sort();
      lines.push(...attrLines("-", c.before, keys, 6).map((l) => l + " -> null"));
    } else {
      const keys = c.keys.slice().sort();
      if (c.before.id)
        lines.push(
          `        id${" ".repeat(Math.max(0, Math.max(...keys.map((k) => k.length)) - 2))} = ${JSON.stringify(c.before.id)}`,
        );
      for (const k of keys) {
        const forced = c.action === "replace" && c.force.includes(k) ? " # forces replacement" : "";
        lines.push(`      ~ ${k} = ${hv(c.before[k] ?? null, 6)} -> ${hv(c.after[k] ?? null, 6)}${forced}`);
      }
      if (c.action === "replace" && c.force[0] === "(-replace)")
        lines.splice(1, 0, `  # (replace requested by -replace)`);
      lines.push(`        # (${Object.keys(c.before).length - keys.length - 1} unchanged attributes hidden)`);
    }
    lines.push("    }");
    return lines.join("\n");
  }
  function renderDrift(drift) {
    if (!drift.length) return "";
    const out = [
      "",
      "Note: Objects have changed outside of Terraform",
      "",
      "Terraform detected the following changes made outside of Terraform since the",
      'last "terraform apply" which may have affected this plan:',
      "",
    ];
    for (const d of drift) {
      const [type, name] = d.addr.split(".");
      if (d.gone) {
        out.push(`  # ${d.addr} has been deleted`, `  - resource "${type}" "${name}" {`, "    }", "");
        continue;
      }
      out.push(`  # ${d.addr} has changed`, `  ~ resource "${type}" "${name}" {`);
      for (const k of d.keys.sort())
        out.push(`      ~ ${k} = ${hv(d.before[k] ?? null, 6)} -> ${hv(d.after[k] ?? null, 6)}`);
      out.push("    }", "");
    }
    out.push(
      "",
      "Unless you have made equivalent changes to your configuration, or ignored the",
      "relevant attributes using ignore_changes, the following plan may include",
      "actions to undo or respond to these changes.",
      "",
      "─────────────────────────────────────────────────────────────────────────────",
    );
    return out.join("\n");
  }
  function counts(changes) {
    const n = { add: 0, change: 0, destroy: 0 };
    for (const c of changes) {
      if (c.action === "create") n.add++;
      if (c.action === "update") n.change++;
      if (c.action === "delete") n.destroy++;
      if (c.action === "replace") {
        n.add++;
        n.destroy++;
      }
    }
    return n;
  }
  function renderPlan(plan) {
    const out = [];
    for (const d of plan.drift) if (!d.gone) out.push(`${d.addr}: Refreshing state... [id=${d.before.id}]`);
    for (const addr of Object.keys(plan.real))
      if (!plan.drift.find((d) => d.addr === addr)) out.push(`${addr}: Refreshing state... [id=${plan.real[addr].id}]`);
    const driftText = renderDrift(plan.drift);
    if (driftText) out.push(driftText);
    const outChanged = Object.entries(plan.outputs).filter(
      ([k, o]) => !plan.st.outputs || !plan.st.outputs[k] || !sameVal(plan.st.outputs[k].value, o.value),
    );
    if (!plan.changes.length && !outChanged.length) {
      out.push(
        "",
        "No changes. Your infrastructure matches the configuration.",
        "",
        "Terraform has compared your real infrastructure against your configuration",
        "and found no differences, so no changes are needed.",
      );
      return { text: out.join("\n").replace(/^\n+/, ""), none: true };
    }
    if (plan.changes.length) {
      const kinds = new Set(plan.changes.map((c) => c.action));
      out.push(
        "",
        "Terraform used the selected providers to generate the following execution",
        "plan. Resource actions are indicated with the following symbols:",
        ...[
          ["create", "  + create"],
          ["update", "  ~ update in-place"],
          ["delete", "  - destroy"],
          ["replace", "-/+ destroy and then create replacement"],
        ]
          .filter(([k]) => kinds.has(k))
          .map(([, l]) => l),
        "",
        "Terraform will perform the following actions:",
        "",
      );
      for (const c of plan.changes) out.push(renderChange(c), "");
      const n = counts(plan.changes);
      out.push(`Plan: ${n.add} to add, ${n.change} to change, ${n.destroy} to destroy.`);
    }
    if (outChanged.length) {
      out.push("", "Changes to Outputs:");
      for (const [k, o] of outChanged)
        out.push(
          `  ${plan.st.outputs && plan.st.outputs[k] ? "~" : "+"} ${k} = ${o.sensitive ? "(sensitive value)" : hv(o.value, 2)}`,
        );
    }
    if (!plan.changes.length)
      out.push(
        "",
        "You can apply this plan to save these new output values to the Terraform",
        "state, without changing any real infrastructure.",
      );
    return { text: out.join("\n").replace(/^\n+/, ""), none: false };
  }
  function box(err, color = "Error") {
    const lines = [`╷`, `│ ${color}: ${err.summary || err.message}`, `│ `];
    if (err.file) lines.push(`│   on ${err.file} line ${err.line || 1}:`, "│ ");
    if (err.detail) for (const l of err.detail.split("\n")) lines.push(`│ ${l}`);
    lines.push("╵");
    return lines.join("\n");
  }

  /* ---------------------------------------------------------------- apply */
  function applyPlan(ctx, dir, cfg, plan) {
    const env = plan.env;
    const out = [];
    const state = Object.assign({}, plan.real);
    const n = { add: 0, change: 0, destroy: 0 };
    let error = null;
    const known = Object.assign({}, plan.real);
    const pending = plan.changes.slice();
    const t = (addr) => `${2 + (U.hash(addr) % 9)}s`;
    // destroys of orphans first (reverse), then creates/updates/replaces in dependency order
    const dels = pending.filter((c) => c.action === "delete").reverse();
    for (const c of dels) {
      out.push(`${c.addr}: Destroying... [id=${c.before.id}]`);
      try {
        SCHEMA[c.type].destroy(env, c.before);
        delete state[c.addr];
        delete known[c.addr];
        n.destroy++;
        out.push(`${c.addr}: Destruction complete after ${t(c.addr)}`);
      } catch (e) {
        error = { summary: e.message.split(":")[0].replace(/^(\w+ )/, "$1"), detail: e.message };
        break;
      }
    }
    if (!error) {
      const todo = pending.filter((c) => c.action !== "delete");
      for (let guard = 0; todo.length && guard < 50; guard++) {
        for (let i = 0; i < todo.length; i++) {
          const c = todo[i];
          const r = cfg.resources.find((x) => x.addr === c.addr);
          env.res = known;
          env.deps = new Set();
          const desired = resourceArgs(r, env);
          env.deps = null;
          if (Object.values(desired).some((v) => isUnknown(v) || (Array.isArray(v) && v.some(isUnknown)))) continue;
          todo.splice(i--, 1);
          try {
            if (c.action === "replace") {
              out.push(`${c.addr}: Destroying... [id=${c.before.id}]`);
              SCHEMA[c.type].destroy(env, c.before);
              out.push(`${c.addr}: Destruction complete after ${t(c.addr)}`);
              n.destroy++;
            }
            if (c.action === "update") {
              out.push(`${c.addr}: Modifying... [id=${c.before.id}]`);
              state[c.addr] = known[c.addr] = SCHEMA[c.type].update(env, c.before, desired);
              out.push(`${c.addr}: Modifications complete after ${t(c.addr)} [id=${state[c.addr].id}]`);
              n.change++;
            } else {
              out.push(`${c.addr}: Creating...`);
              state[c.addr] = known[c.addr] = SCHEMA[c.type].create(env, desired);
              out.push(`${c.addr}: Creation complete after ${t(c.addr)} [id=${state[c.addr].id}]`);
              n.add++;
            }
          } catch (e) {
            if (c.action === "replace") delete state[c.addr];
            error = { summary: e.message.split(":")[0], detail: e.message, file: r.file, line: r.line };
            break;
          }
        }
        if (error) break;
      }
    }
    env.res = known;
    const outputs = {};
    for (const o of cfg.outputs) {
      const v = evalExpr(o.body.attrs.value, Object.assign({}, env, { file: o.file }));
      if (!isUnknown(v))
        outputs[o.name] = Object.assign(
          {
            value: v,
            type:
              typeof v === "number"
                ? "number"
                : typeof v === "boolean"
                  ? "bool"
                  : Array.isArray(v)
                    ? ["list", "string"]
                    : U.isObj(v)
                      ? ["object", {}]
                      : "string",
          },
          o.body.attrs.sensitive && o.body.attrs.sensitive.lit ? { sensitive: true } : {},
        );
    }
    writeState(ctx, dir, plan.st, state, error ? plan.st.outputs || {} : outputs);
    ctx.world.emit(`terraform apply: ${n.add} added, ${n.change} changed, ${n.destroy} destroyed`);
    return { out, n, error, outputs };
  }
  function outputsText(outputs) {
    const keys = Object.keys(outputs).sort();
    if (!keys.length) return "";
    const w = Math.max(...keys.map((k) => k.length));
    return (
      "\n\nOutputs:\n\n" +
      keys.map((k) => `${k.padEnd(w)} = ${outputs[k].sensitive ? "<sensitive>" : hv(outputs[k].value, 0)}`).join("\n")
    );
  }

  /* ---------------------------------------------------------------- fmt */
  function fmtText(src) {
    const lines = src.replace(/\r\n?/g, "\n").replace(/\t/g, "  ").split("\n");
    let depth = 0;
    const out = [];
    for (const raw of lines) {
      const l = raw.trim();
      if (/^[}\]]/.test(l)) depth = Math.max(0, depth - 1);
      out.push(
        l
          ? "  ".repeat(depth) +
              l.replace(/\s*=\s*/, (m, i) => ((l.slice(0, i).match(/"/g) || []).length % 2 ? m : " = "))
          : "",
      );
      const opens = (l.replace(/"(?:[^"\\]|\\.)*"/g, "").match(/[{[]/g) || []).length;
      const closes = (l.replace(/"(?:[^"\\]|\\.)*"/g, "").match(/[}\]]/g) || []).length;
      depth = Math.max(0, depth + opens - closes + (/^[}\]]/.test(l) ? 1 : 0));
    }
    // align = in runs of one-line arguments at the same depth
    for (let i = 0; i < out.length;) {
      const m = /^( *)([\w-]+) = /.exec(out[i]);
      if (!m) {
        i++;
        continue;
      }
      let j = i;
      const ind = m[1];
      while (
        j < out.length &&
        new RegExp("^" + ind + "[\\w-]+ = ").test(out[j]) &&
        !/[{[]$/.test(out[j - 1 >= i ? j - 1 : j].trimEnd())
      )
        j++;
      const run = out.slice(i, Math.max(j, i + 1));
      const w = Math.max(...run.map((l) => /^ *([\w-]+)/.exec(l)[1].length));
      for (let k = i; k < Math.max(j, i + 1); k++)
        out[k] = out[k].replace(/^( *)([\w-]+) = /, (s, a, b) => a + b.padEnd(w) + " = ");
      i = Math.max(j, i + 1);
    }
    return out
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/\s*$/, "\n");
  }
  IG.terraform = { parse, fmtText, SCHEMA, loadConfig };

  /* ---------------------------------------------------------------- command */
  const TF_VF = [
    "var",
    "var-file",
    "out",
    "replace",
    "target",
    "chdir",
    "state",
    "refresh",
    "parallelism",
    "lock-timeout",
  ];
  C.terraform = (argv, ctx) => {
    if (ctx.pod || ctx.container) return { stdout: "", stderr: "sh: terraform: not found\n", code: 127 };
    const chd = argv.find((x) => x.startsWith("-chdir="));
    const args = argv.filter((x) => x !== chd).map((x) => x.replace(/^-([a-z][\w-]*=?)/, "--$1"));
    const a = U.args(args, TF_VF);
    const verb = a.pos[0];
    const dir = chd ? ctx.resolve(chd.slice(7)) : ctx.cwd;
    const usage =
      "Usage: terraform [global options] <subcommand> [args]\n\nThe available commands for execution are listed below.\nThe primary workflow commands are given first, followed by\nless common or more advanced commands.\n\nMain commands:\n  init          Prepare your working directory for other commands\n  validate      Check whether the configuration is valid\n  plan          Show changes required by the current configuration\n  apply         Create or update infrastructure\n  destroy       Destroy previously-created infrastructure\n\nAll other commands:\n  fmt           Reformat your configuration in the standard style\n  output        Show output values from your root module\n  providers     Show the providers required for this configuration\n  show          Show the current state or a saved plan\n  state         Advanced state management\n  version       Show the current Terraform version";
    if (!verb || verb === "help" || a.flags.help || a.flags.h) return ok(usage);
    if (verb === "version" || a.flags.version || a.flags.v)
      return ok(
        `Terraform v${VERSION}\non linux_amd64` +
          Object.entries(PROVIDERS)
            .filter(([n]) => ctx.vfs.isDir(dir + "/.terraform/providers/registry.terraform.io/hashicorp/" + n))
            .map(([, p]) => `\n+ provider registry.terraform.io/${p.source} v${p.version}`)
            .join(""),
      );
    if (!ctx.vfs.isDir(dir)) return fail(`chdir ${dir}: no such file or directory`);
    if (verb === "fmt") {
      const targets = ctx.vfs.children(dir).filter((c) => !c.dir && /\.tf(vars)?$/.test(c.name));
      const changed = [];
      for (const f of targets) {
        const src = ctx.vfs.read(f.path);
        const next = fmtText(src);
        if (next === src) continue;
        changed.push(f.name);
        if (!a.flags.check) {
          if (!ctx.shell.canWrite(f.path))
            return fail(`╷\n│ Error: Failed to write file\n│ \n│ open ${f.name}: permission denied\n╵`);
          ctx.vfs.write(f.path, next, {});
        }
      }
      return { out: changed.join("\n"), code: a.flags.check && changed.length ? 3 : 0 };
    }
    let cfg;
    try {
      cfg = loadConfig(ctx, dir);
    } catch (e) {
      return fail(box(e));
    }
    if (!cfg.files.length && verb !== "state" && verb !== "output" && verb !== "show")
      return fail(
        verb === "init"
          ? "Terraform initialized in an empty directory!\n\nThe directory has no Terraform configuration files. You may begin working\nwith Terraform immediately by creating Terraform configuration files."
          : box({
              summary: "No configuration files",
              detail: `${verb === "plan" ? "Plan" : verb === "apply" ? "Apply" : "Validate"} requires configuration to be present. Planning without a configuration would\nmark everything for destruction, which is normally not what is desired. If you\nwould like to destroy everything, run '${verb === "plan" ? "terraform plan" : "terraform apply"}' with the -destroy option. Otherwise,\ncreate a Terraform configuration file (.tf file) and try again.`,
            }),
      );
    const own = { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) };
    const lockFile = dir + "/.terraform.lock.hcl";
    const installed = (n) => ctx.vfs.isDir(dir + "/.terraform/providers/registry.terraform.io/hashicorp/" + n);
    if (verb === "init") {
      const out = ["Initializing the backend...", "Initializing provider plugins..."];
      const lock = ctx.vfs.read(lockFile);
      for (const n of cfg.providerNames) {
        const p = PROVIDERS[n];
        if (!p)
          return fail(
            out.join("\n") +
              "\n" +
              box({
                summary: "Failed to query available provider packages",
                detail: `Could not retrieve the list of available versions for provider hashicorp/${n}: provider registry registry.terraform.io does not have a provider named registry.terraform.io/hashicorp/${n}`,
              }),
          );
        if (lock && lock.includes(p.source))
          out.push(`- Reusing previous version of ${p.source} from the dependency lock file`);
        else
          out.push(
            `- Finding ${p.source} versions matching "${(cfg.required[n] && cfg.required[n].version) || p.constraint || ""}"...`.replace(
              ' matching ""',
              " ",
            ),
          );
        if (installed(n) && !a.flags.upgrade) out.push(`- Using previously-installed ${p.source} v${p.version}`);
        else {
          out.push(
            `- Installing ${p.source} v${p.version}...`,
            `- Installed ${p.source} v${p.version} (signed by HashiCorp)`,
          );
          const pd = `${dir}/.terraform/providers/registry.terraform.io/hashicorp/${n}/${p.version}/linux_amd64`;
          ctx.vfs.mkdirp(pd, own);
          ctx.vfs.write(
            `${pd}/terraform-provider-${n}_v${p.version}_x5`,
            "\x7fELF",
            Object.assign({ mode: 0o755, size: 2.6e8 + (U.hash(n) % 1e7) }, own),
          );
        }
      }
      if (!lock) {
        ctx.vfs.write(
          lockFile,
          '# This file is maintained automatically by "terraform init".\n# Manual edits may be lost in future updates.\n' +
            cfg.providerNames
              .map((n) => PROVIDERS[n])
              .map(
                (p) =>
                  `\nprovider "registry.terraform.io/${p.source}" {\n  version     = "${p.version}"\n${p.constraint ? `  constraints = "${p.constraint}"\n` : ""}  hashes = [\n    "h1:${U.b64(U.hex(p.source + p.version, 32)).slice(0, 43)}=",\n  ]\n}\n`,
              )
              .join(""),
          Object.assign({ mode: 0o644 }, own),
        );
        out.push(
          "Terraform has created a lock file .terraform.lock.hcl to record the provider",
          "selections it made above. Include this file in your version control repository",
          "so that Terraform can guarantee to make the same selections by default when",
          'you run "terraform init" in the future.',
        );
      }
      out.push(
        "",
        "Terraform has been successfully initialized!",
        "",
        'You may now begin working with Terraform. Try running "terraform plan" to see',
        "any changes that are required for your infrastructure. All Terraform commands",
        "should now work.",
        "",
        "If you ever set or change modules or backend configuration for Terraform,",
        "rerun this command to reinitialize your working directory. If you forget, other",
        "commands will detect it and remind you to do so if necessary.",
      );
      return ok(out.join("\n"));
    }
    const missing = cfg.providerNames.filter((n) => !installed(n));
    const locked = ctx.vfs.read(lockFile) || "";
    if (
      missing.length &&
      missing.every((n) => PROVIDERS[n] && locked.includes(PROVIDERS[n].source)) &&
      !["fmt", "output", "show", "state", "providers"].includes(verb)
    )
      return fail(
        box({
          summary: "Required plugins are not installed",
          detail:
            "The installed provider plugins are not consistent with the packages\nselected in the dependency lock file:\n" +
            missing
              .map(
                (n) =>
                  `  - registry.terraform.io/${PROVIDERS[n].source}: there is no package for registry.terraform.io/${PROVIDERS[n].source} ${PROVIDERS[n].version} cached in .terraform/providers`,
              )
              .join("\n") +
            "\n\nTerraform uses external plugins to integrate with a variety of different\ninfrastructure services. To download the plugins required for this\nconfiguration, run:\n  terraform init",
        }),
      );
    if (missing.length && !["fmt", "output", "show", "state", "providers"].includes(verb))
      return fail(
        box({
          summary: "Inconsistent dependency lock file",
          detail:
            "The following dependency selections recorded in the lock file are inconsistent\nwith the current configuration:\n" +
            missing
              .map(
                (n) =>
                  `  - provider registry.terraform.io/hashicorp/${n}: required by this configuration but no version is selected`,
              )
              .join("\n") +
            "\n\nTo make the initial dependency selections that will initialize the dependency\nlock file, run:\n  terraform init",
        }),
      );
    if (verb === "providers")
      return ok(
        "\nProviders required by configuration:\n.\n" +
          cfg.providerNames
            .map(
              (n) =>
                `├── provider[registry.terraform.io/${(PROVIDERS[n] || { source: "hashicorp/" + n }).source}]${cfg.required[n] && cfg.required[n].version ? " " + cfg.required[n].version : ""}`,
            )
            .join("\n"),
      );
    let vars;
    try {
      vars = verb === "state" || verb === "output" || verb === "show" ? {} : inputVars(ctx, cfg, a, dir);
    } catch (e) {
      return fail(box(e));
    }
    const needAws = cfg.providerNames.includes("aws");
    if (needAws && ["plan", "apply", "destroy"].includes(verb) && (!ctx.world.aws || !ctx.world.features.has("aws")))
      return fail(
        box({
          summary: "No valid credential sources found",
          detail:
            '  with provider["registry.terraform.io/hashicorp/aws"],\n  on providers.tf line 1, in provider "aws":\n\nPlease see https://registry.terraform.io/providers/hashicorp/aws\nfor more information about providing credentials.\n\nError: failed to refresh cached credentials, no EC2 IMDS role found, operation\nerror ec2imds: GetMetadata, request canceled, context deadline exceeded',
        }),
      );
    if (verb === "validate") {
      try {
        const env = baseEnv(
          ctx,
          dir,
          cfg,
          Object.fromEntries(Object.keys(cfg.variables).map((k) => [k, vars[k] ?? UNKNOWN])),
        );
        evalLocals(cfg, env);
        for (const r of cfg.resources) resourceArgs(r, env);
        for (const o of cfg.outputs) evalExpr(o.body.attrs.value, Object.assign({}, env, { file: o.file }));
      } catch (e) {
        return fail(box(e));
      }
      return ok(
        a.flags.json
          ? JSON.stringify({ format_version: "1.0", valid: true, error_count: 0, warning_count: 0, diagnostics: [] })
          : "Success! The configuration is valid.",
      );
    }
    if (verb === "plan" || verb === "apply" || verb === "destroy") {
      if (verb === "destroy") a.flags.destroy = true;
      const planFile = verb === "apply" && a.pos[1] ? ctx.resolve(a.pos[1]) : null;
      let plan;
      try {
        if (planFile) {
          if (!ctx.vfs.isFile(planFile))
            return fail(
              box({
                summary: 'Failed to load "' + a.pos[1] + '" as a plan file',
                detail: `Error: stat ${a.pos[1]}: no such file or directory`,
              }),
            );
          let saved;
          try {
            saved = JSON.parse(ctx.vfs.read(planFile).replace(/^PK\x03\x04/, ""));
          } catch {
            return fail(
              box({ summary: 'Failed to load "' + a.pos[1] + '" as a plan file', detail: "zip: not a valid zip file" }),
            );
          }
          const st = readState(ctx, dir);
          if ((st.serial || 0) !== saved.serial)
            return fail(
              box({
                summary: "Saved plan is stale",
                detail:
                  "The given plan file can no longer be applied because the state was changed by\nanother operation after the plan was created.",
              }),
            );
          Object.assign(a.flags, saved.flags);
        }
        plan = makePlan(ctx, dir, cfg, vars, a);
      } catch (e) {
        return fail(box(e));
      }
      const r = renderPlan(plan);
      ctx.world.tfLast = {
        dir,
        verb,
        none: r.none,
        at: ctx.world.now(),
        changes: plan.changes.length,
        drift: plan.drift.length,
      };
      if (plan.drift.length) ctx.world.tfSawDrift = true;
      if (verb === "plan") {
        let text = r.text;
        const outFile = U.first(a.flags.out);
        if (outFile) {
          const p = ctx.resolve(outFile);
          const why = IG.cannotWrite(ctx, p);
          if (why)
            return fail(box({ summary: "Failed to write plan file", detail: `open ${outFile}: ${why.toLowerCase()}` }));
          ctx.vfs.write(
            p,
            "PK\x03\x04" +
              JSON.stringify({
                serial: plan.st.serial || 0,
                flags: {
                  "var": a.flags.var,
                  "var-file": a.flags["var-file"],
                  "destroy": a.flags.destroy,
                  "replace": a.flags.replace,
                },
              }),
            Object.assign({ size: 4000 + plan.changes.length * 900 }, own),
          );
          text += `\n\n─────────────────────────────────────────────────────────────────────────────\n\nSaved the plan to: ${outFile}\n\nTo perform exactly these actions, run the following command to apply:\n    terraform apply "${outFile}"`;
        } else if (!r.none)
          text +=
            "\n\n─────────────────────────────────────────────────────────────────────────────\n\nNote: You didn't use the -out option to save this plan, so Terraform can't\nguarantee to take exactly these actions if you run \"terraform apply\" now.";
        return { out: text, code: a.flags["detailed-exitcode"] && !r.none ? 2 : 0 };
      }
      if (r.none && verb === "apply")
        return ok(
          r.text +
            "\n\nApply complete! Resources: 0 added, 0 changed, 0 destroyed." +
            outputsText(Object.fromEntries(Object.entries(plan.outputs).filter(([, o]) => !isUnknown(o.value)))),
        );
      if (r.none && verb === "destroy")
        return ok(
          r.text.replace(
            "No changes. Your infrastructure matches the configuration.",
            "No changes. No objects need to be destroyed.",
          ) + "\n\nDestroy complete! Resources: 0 destroyed.",
        );
      const approve = planFile || a.flags["auto-approve"] || (ctx.hasStdin && /^yes\b/.test(String(ctx.stdin).trim()));
      const ask =
        verb === "destroy"
          ? "\n\nDo you really want to destroy all resources?\n  Terraform will destroy all your managed infrastructure, as shown above.\n  There is no undo. Only 'yes' will be accepted to confirm.\n\n  Enter a value: "
          : "\n\nDo you want to perform these actions?\n  Terraform will perform the actions described above.\n  Only 'yes' will be accepted to approve.\n\n  Enter a value: ";
      if (!approve)
        return fail(
          (planFile ? "" : r.text) +
            ask +
            "\n\n" +
            (verb === "destroy" ? "Destroy cancelled." : "Apply cancelled.") +
            "\n" +
            IG.t("ℹ 確認なしで実行するには -auto-approve を付けます（echo yes | terraform {0} でも可）。", { 0: verb }),
        );
      const res = applyPlan(ctx, dir, cfg, plan);
      const head =
        (planFile ? "" : r.text + (a.flags["auto-approve"] ? "" : ask + "yes") + "\n\n") + res.out.join("\n");
      if (res.error) return fail(head + "\n" + box(res.error));
      ctx.world.tfLast.applied = true;
      return ok(
        head +
          "\n\n" +
          (verb === "destroy"
            ? `Destroy complete! Resources: ${res.n.destroy} destroyed.`
            : `Apply complete! Resources: ${res.n.add} added, ${res.n.change} changed, ${res.n.destroy} destroyed.`) +
          (verb === "destroy" ? "" : outputsText(res.outputs)),
      );
    }
    let st;
    try {
      st = readState(ctx, dir);
    } catch (e) {
      return fail(box(e));
    }
    const map = stateMap(st);
    if (verb === "output") {
      const outs = st.outputs || {};
      const name = a.pos[1];
      if (name) {
        if (!outs[name])
          return fail(
            box({
              summary: 'Output "' + name + '" not found',
              detail:
                "The output variable requested could not be found in the state file. If you\nrecently added this to your configuration, be sure to run `terraform apply`,\nsince the state won't be updated with new output variables until that command\nis run.",
            }),
          );
        if (a.flags.raw) return ok(String(outs[name].value));
        if (a.flags.json) return ok(JSON.stringify(outs[name].value));
        return ok(hv(outs[name].value, 0));
      }
      if (a.flags.json) return ok(JSON.stringify(outs, null, 2));
      if (!Object.keys(outs).length)
        return ok(
          box(
            {
              summary: "No outputs found",
              detail:
                "The state file either has no outputs defined, or all the defined outputs are\nempty. Please define an output in your configuration with the `output` keyword\nand run `terraform refresh` for it to become available. If you are using\ninterpolation, please verify the interpolated value is not empty. You can use\nthe `terraform console` command to assist.",
            },
            "Warning",
          ),
        );
      return ok(outputsText(outs).replace(/^\n+Outputs:\n\n/, ""));
    }
    if (verb === "show") {
      if (a.pos[1]) return ok(IG.t("ℹ 保存した plan の中身は terraform apply {0} で適用できます。", { 0: a.pos[1] }));
      if (!Object.keys(map).length) return ok("The state file is empty. No resources are represented.");
      return ok(
        Object.entries(map)
          .map(([addr, at]) => {
            const [type, name] = addr.split(".");
            const keys = Object.keys(at)
              .filter((k) => at[k] !== null && at[k] !== "")
              .sort();
            const w = Math.max(...keys.map((k) => k.length));
            return `# ${addr}:\nresource "${type}" "${name}" {\n${keys.map((k) => `    ${k.padEnd(w)} = ${hv(at[k], 2)}`).join("\n")}\n}`;
          })
          .join("\n\n") +
          (Object.keys(st.outputs || {}).length ? "\n\n" + outputsText(st.outputs).replace(/^\n+/, "") : ""),
      );
    }
    if (verb === "state") {
      const sub = a.pos[1];
      if (sub === "list") {
        const want = a.pos.slice(2);
        return ok(
          Object.keys(map)
            .filter((k) => !want.length || want.some((x) => k === x || k.startsWith(x + ".")))
            .join("\n"),
        );
      }
      if (sub === "show") {
        const addr = a.pos[2];
        if (!addr)
          return fail("Exactly one argument expected.\nUsage: terraform [global options] state show [options] ADDRESS");
        if (!map[addr])
          return fail(
            `No instance found for the given address!\n\nThis command requires that the address references one specific instance.\nTo view the available instances, use "terraform state list". Please modify \nthe address to reference a specific instance.`,
          );
        const [type, name] = addr.split(".");
        const at = map[addr];
        const keys = Object.keys(at)
          .filter((k) => at[k] !== null && at[k] !== "")
          .sort();
        const w = Math.max(...keys.map((k) => k.length));
        return ok(
          `# ${addr}:\nresource "${type}" "${name}" {\n${keys.map((k) => `    ${k.padEnd(w)} = ${hv(at[k], 2)}`).join("\n")}\n}`,
        );
      }
      if (sub === "rm") {
        const addrs = a.pos.slice(2);
        if (!addrs.length)
          return fail(box({ summary: "Invalid number of arguments", detail: "At least one address is required." }));
        for (const x of addrs)
          if (!map[x])
            return fail(
              box({
                summary: "Invalid target address",
                detail: `No matching objects found. To view the available instances, use "terraform state list". Please modify the address to reference a specific instance.`,
              }),
            );
        for (const x of addrs) delete map[x];
        writeState(ctx, dir, st, map, st.outputs || {});
        return ok(
          addrs.map((x) => `Removed ${x}`).join("\n") + `\nSuccessfully removed ${addrs.length} resource instance(s).`,
        );
      }
      return fail(
        "Usage: terraform [global options] state <subcommand> [options] [args]\n\n  This command has subcommands for advanced state management.\n\nSubcommands:\n    list                List resources in the state\n    rm                  Remove instances from the state\n    show                Show a resource in the state",
      );
    }
    return fail(
      `Terraform has no command named "${verb}".\n\nTo see all of Terraform's top-level commands, run:\n  terraform -help`,
    );
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
