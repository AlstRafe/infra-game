/* JMESPath, the language of `aws … --query`: the whole grammar and every function, with the messages of the Python
 * library that the AWS CLI uses. compile(expression) gives a function from data to the result, or throws an Error. */
(function (IG) {
  "use strict";

  /* ================================================================ values as Python writes them */
  const typeOf = (v) =>
    v === null || v === undefined
      ? "null"
      : Array.isArray(v)
        ? "array"
        : v instanceof Reference
          ? "expref"
          : typeof v === "object"
            ? "object"
            : typeof v;
  const PYTHON = { boolean: "bool", array: "list", object: "dict", null: "NoneType", string: "str", number: "int" };
  /** str() of a value: True, None, {'a': 1} */
  function python(v, inside = false) {
    switch (typeOf(v)) {
      case "null":
        return "None";
      case "boolean":
        return v ? "True" : "False";
      case "string":
        return inside ? (v.includes("'") && !v.includes('"') ? `"${v}"` : `'${v.replace(/'/g, "\\'")}'`) : v;
      case "array":
        return `[${v.map((x) => python(x, true)).join(", ")}]`;
      case "object":
        return `{${Object.entries(v)
          .map(([k, x]) => `${python(k, true)}: ${python(x, true)}`)
          .join(", ")}}`;
      default:
        return String(v);
    }
  }
  const same = (a, b) => {
    const kind = typeOf(a);
    if (kind !== typeOf(b)) return false;
    if (kind === "array") return a.length === b.length && a.every((x, i) => same(x, b[i]));
    if (kind === "object") {
      const keys = Object.keys(a);
      return keys.length === Object.keys(b).length && keys.every((k) => k in b && same(a[k], b[k]));
    }
    return kind === "null" || a === b;
  };
  const isFalse = (v) =>
    v === null ||
    v === undefined ||
    v === false ||
    v === "" ||
    (Array.isArray(v) && !v.length) ||
    (typeOf(v) === "object" && !Object.keys(v).length);
  // Python compares strings by code point
  const order = (a, b) => {
    if (typeof a !== "string") return a - b;
    const x = [...a];
    const y = [...b];
    for (let i = 0; i < x.length && i < y.length; i++)
      if (x[i] !== y[i]) return x[i].codePointAt(0) - y[i].codePointAt(0);
    return x.length - y.length;
  };

  /* ================================================================ words */
  const SIMPLE = { ".": "dot", "*": "star", "]": "rbracket", ",": "comma", ":": "colon", "@": "current", "(": "lparen", ")": "rparen", "{": "lbrace", "}": "rbrace" }; // prettier-ignore
  const PAIRS = { "|": ["|", "or", "pipe"], "&": ["&", "and", "expref"], "<": ["=", "lte", "lt"], ">": ["=", "gte", "gt"], "!": ["=", "ne", "not"] }; // prettier-ignore
  function tokens(text) {
    if (!text) throw new Error("Invalid JMESPath expression: cannot be empty.");
    const out = [];
    let i = 0;
    const bad = (at, message) => new Error(`Bad jmespath expression: ${message}:\n${text}\n${" ".repeat(at)}^`);
    const until = (mark) => {
      const start = i++;
      let s = "";
      while (text[i] !== mark) {
        if (text[i] === "\\") {
          s += "\\";
          i++;
        }
        if (i >= text.length) throw bad(start, `Unclosed ${mark} delimiter`);
        s += text[i++];
      }
      i++;
      return s;
    };
    const add = (type, value, start) => out.push({ type, value, start });
    while (i < text.length) {
      const c = text[i];
      const start = i;
      if (SIMPLE[c]) {
        i++;
        add(SIMPLE[c], c, start);
      } else if (/[A-Za-z_]/.test(c)) {
        const [word] = /^\w+/.exec(text.slice(i));
        i += word.length;
        add("unquoted_identifier", word, start);
      } else if (/[ \t\n\r]/.test(c)) i++;
      else if (c === "[") {
        i++;
        if (text[i] === "]") {
          i++;
          add("flatten", "[]", start);
        } else if (text[i] === "?") {
          i++;
          add("filter", "[?", start);
        } else add("lbracket", "[", start);
      } else if (c === "'") add("literal", until("'").replace(/\\'/g, "'"), start);
      else if (PAIRS[c]) {
        const [next, both, one] = PAIRS[c];
        i++;
        if (text[i] === next) {
          i++;
          add(both, c + next, start);
        } else add(one, c, start);
      } else if (c === "`") {
        const word = until("`").replace(/\\`/g, "`");
        let value;
        try {
          value = JSON.parse(word);
        } catch (e) {
          // `running` stands for "running"
          try {
            value = JSON.parse(`"${word.trimStart()}"`);
          } catch (e2) {
            throw bad(start, `Bad token ${word}`);
          }
        }
        add("literal", value, start);
      } else if (/[\d-]/.test(c)) {
        const [word] = /^-?\d*/.exec(text.slice(i));
        i += word.length;
        if (word === "-") throw bad(start, "Unknown token '-'");
        add("number", Number(word), start);
      } else if (c === '"') {
        const word = until('"');
        try {
          add("quoted_identifier", JSON.parse(`"${word}"`), start);
        } catch (e) {
          throw bad(start, "Invalid \\escape");
        }
      } else if (c === "=") {
        if (text[i + 1] !== "=") throw bad(i, "Unknown token '='");
        i += 2;
        add("eq", "==", start + 1);
      } else throw bad(i, `Unknown token ${c}`);
    }
    add("eof", "", text.length);
    return out;
  }

  /* ================================================================ grammar */
  const POWER = {
    pipe: 1,
    or: 2,
    and: 3,
    eq: 5,
    gt: 5,
    lt: 5,
    gte: 5,
    lte: 5,
    ne: 5,
    flatten: 9,
    star: 20,
    filter: 21,
    dot: 40,
    not: 45,
    lbrace: 50,
    lbracket: 55,
    lparen: 60,
  };
  const COMPARE = ["eq", "ne", "gt", "gte", "lt", "lte"];
  const SELF = { type: "self" };
  function parse(text) {
    const toks = tokens(text);
    let p = 0;
    const at = (n = 0) => toks[p + n];
    const power = () => POWER[at().type] || 0;
    const cut = () =>
      new Error(`Invalid jmespath expression: Incomplete expression:\n"${text}"\n${" ".repeat(text.length + 1)}^`);
    const wrong = (tok, why) =>
      new Error(`${why}: Parse error at column ${tok.start}, token "${python(tok.value)}" (${tok.type.toUpperCase()}), for expression:\n"${text}"\n${" ".repeat(tok.start + 1)}^`); // prettier-ignore
    const match = (...types) => {
      const tok = at();
      if (!types.includes(tok.type) && tok.type === "eof") throw cut();
      if (!types.includes(tok.type))
        throw wrong(tok, `Expecting: ${types.length > 1 ? python(types) : types[0]}, got: ${tok.type}`);
      p++;
      return tok;
    };
    /** What follows a projection goes for each of its elements. */
    function each(strength) {
      const { type } = at();
      if (power() < 10) return SELF;
      if (type === "lbracket" || type === "filter") return expression(strength);
      if (type !== "dot") throw wrong(at(), "syntax error");
      p++;
      return afterDot(strength);
    }
    function afterDot(strength) {
      const { type } = at();
      if (["quoted_identifier", "unquoted_identifier", "star"].includes(type)) return expression(strength);
      if (type === "lbracket") {
        p++;
        return selectList();
      }
      if (type === "lbrace") {
        p++;
        return selectHash();
      }
      const may = python(["quoted_identifier", "unquoted_identifier", "lbracket", "lbrace"]);
      throw wrong(at(), `Expecting: ${may}, got: ${type}`);
    }
    function selectList() {
      const items = [];
      for (;;) {
        items.push(expression());
        if (at().type === "rbracket") break;
        match("comma");
      }
      p++;
      return { type: "list", items };
    }
    function selectHash() {
      const items = [];
      for (;;) {
        const { value } = match("quoted_identifier", "unquoted_identifier");
        match("colon");
        items.push([value, expression()]);
        if (at().type === "comma") p++;
        else if (at().type === "rbrace") {
          p++;
          return { type: "hash", items };
        }
      }
    }
    /** [2], [1:3], [::-1] */
    function index(left) {
      if (at().type !== "colon" && at(1).type !== "colon") {
        const n = at().value;
        p++;
        match("rbracket");
        return { type: "index", left, n };
      }
      const parts = [null, null, null];
      let k = 0;
      while (at().type !== "rbracket" && k < 3) {
        if (at().type === "colon") {
          if (++k === 3) throw wrong(at(), "syntax error");
        } else if (at().type === "number") parts[k] = at().value;
        else throw wrong(at(), "syntax error");
        p++;
      }
      match("rbracket");
      return { type: "map", left: { type: "slice", left, parts }, right: each(POWER.star) };
    }
    const values = (left, strength) => ({ type: "values", left, right: each(strength) });
    const filter = (left) => {
      const test = expression();
      match("rbracket");
      return { type: "filter", left, test, right: at().type === "flatten" ? SELF : each(POWER.filter) };
    };
    const flat = (left) => ({ type: "map", left: { type: "flatten", left }, right: each(POWER.flatten) });
    function first() {
      const tok = at();
      p++;
      switch (tok.type) {
        case "literal":
          return { type: "literal", value: tok.value };
        case "unquoted_identifier":
          return { type: "field", name: tok.value };
        case "quoted_identifier":
          if (at().type === "lparen")
            throw wrong({ ...at(), start: 0 }, "Quoted identifier not allowed for function names.");
          return { type: "field", name: tok.value };
        case "star":
          return at().type === "rbracket" ? { type: "values", left: SELF, right: SELF } : values(SELF, POWER.star);
        case "filter":
          return filter(SELF);
        case "lbrace":
          return selectHash();
        case "lparen": {
          const inner = expression();
          match("rparen");
          return { type: "group", inner };
        }
        case "flatten":
          return flat(SELF);
        case "not":
          return { type: "not", inner: expression(POWER.not) };
        case "lbracket":
          if (["number", "colon"].includes(at().type)) return index(SELF);
          if (at().type === "star" && at(1).type === "rbracket") {
            p += 2;
            return { type: "map", left: SELF, right: each(POWER.star) };
          }
          return selectList();
        case "current":
          return SELF;
        case "expref":
          return { type: "expref", inner: expression() };
        case "eof":
          throw cut();
        default:
          throw wrong(tok, "invalid token");
      }
    }
    function next(left) {
      const tok = at();
      const kind = tok.type;
      p++;
      if (COMPARE.includes(kind)) return { type: "compare", op: kind, left, right: expression(POWER[kind]) };
      switch (kind) {
        case "dot":
          if (at().type === "star") {
            p++;
            return values(left, POWER.dot);
          }
          return { type: "then", left, right: afterDot(POWER.dot) };
        case "pipe":
          return { type: "then", left, right: expression(POWER.pipe) };
        case "or":
        case "and":
          return { type: kind, left, right: expression(POWER[kind]) };
        case "lparen": {
          if (left.type !== "field") {
            const name = at(-2);
            throw wrong(name, `Invalid function name '${python(name.value)}'`);
          }
          const args = [];
          while (at().type !== "rparen") {
            args.push(expression());
            if (at().type === "comma") p++;
          }
          p++;
          return { type: "call", name: left.name, args };
        }
        case "filter":
          return filter(left);
        case "flatten":
          return flat(left);
        case "lbracket":
          if (["number", "colon"].includes(at().type)) return index(left);
          match("star");
          match("rbracket");
          return { type: "map", left, right: each(POWER.star) };
        default:
          throw wrong(tok, "invalid token");
      }
    }
    function expression(strength = 0) {
      let left = first();
      while (strength < power()) left = next(left);
      return left;
    }
    const tree = expression();
    if (at().type !== "eof") throw wrong(at(), `Unexpected token: ${python(at().value)}`);
    return tree;
  }

  /* ================================================================ functions */
  /** &name: an expression that a function applies to every element. */
  class Reference {
    constructor(node) {
      this.node = node;
    }
    of(v) {
      return run(this.node, v);
    }
  }
  const wrongType = (name, value, got, types) =>
    new Error(
      `In function ${name}(), invalid type for value: ${python(value)}, expected one of: ${python(types)}, received: "${got}"`,
    );
  const sorted = (list, key = (x) => x) =>
    list
      .map((x, i) => /** @type {[any, any, number]} */ ([key(x), x, i]))
      .sort((a, b) => order(a[0], b[0]) || a[2] - b[2])
      .map((x) => x[1]);
  const best = (list, sign, key = (x) => x) => {
    let found = null;
    let top;
    for (const x of list) {
      const k = key(x);
      if (top !== undefined && order(k, top) * sign <= 0) continue;
      top = k;
      found = x;
    }
    return found;
  };
  /** The value that an expression has for an element: a number or a string, for all the same. */
  const keyOf = (ref, may, name) => (x) => {
    const v = ref.of(x);
    if (!may.includes(typeOf(v))) throw wrongType(name, v, typeOf(v), may);
    return v;
  };
  // name: [the types of each argument (none: any), what it does]; "..." at the end takes more of the last one
  const FUNCTIONS = {
    abs: [[["number"]], Math.abs],
    avg: [[["array-number"]], (l) => (l.length ? l.reduce((s, x) => s + x, 0) / l.length : null)],
    ceil: [[["number"]], Math.ceil],
    contains: [
      [["array", "string"], []],
      (a, b) => {
        if (typeof a !== "string") return a.some((x) => same(x, b));
        if (typeof b !== "string")
          throw new Error(`'in <string>' requires string as left operand, not ${PYTHON[typeOf(b)]}`);
        return a.includes(b);
      },
    ],
    ends_with: [[["string"], ["string"]], (a, b) => a.endsWith(b)],
    floor: [[["number"]], Math.floor],
    join: [[["string"], ["array-string"]], (sep, l) => l.join(sep)],
    keys: [[["object"]], Object.keys],
    length: [
      [["string", "array", "object"]],
      (v) => (typeof v === "string" ? [...v].length : Array.isArray(v) ? v.length : Object.keys(v).length),
    ],
    map: [[["expref"], ["array"]], (ref, l) => l.map((x) => ref.of(x) ?? null)],
    max: [[["array-number", "array-string"]], (l) => best(l, 1)],
    max_by: [[["array"], ["expref"]], (l, ref) => best(l, 1, keyOf(ref, ["number", "string"], "max_by"))],
    merge: [[["object"], "..."], (...all) => Object.assign({}, ...all)],
    min: [[["array-number", "array-string"]], (l) => best(l, -1)],
    min_by: [[["array"], ["expref"]], (l, ref) => best(l, -1, keyOf(ref, ["number", "string"], "min_by"))],
    not_null: [[[], "..."], (...all) => all.find((x) => x !== null && x !== undefined) ?? null],
    reverse: [[["array", "string"]], (v) => (typeof v === "string" ? [...v].reverse().join("") : [...v].reverse())],
    sort: [[["array-string", "array-number"]], (l) => sorted(l)],
    sort_by: [
      [["array"], ["expref"]],
      (l, ref) => {
        if (!l.length) return l;
        const kind = typeOf(ref.of(l[0]));
        if (kind !== "number" && kind !== "string") throw wrongType("sort_by", l[0], kind, ["string", "number"]);
        return sorted(l, keyOf(ref, [kind], "sort_by"));
      },
    ],
    starts_with: [[["string"], ["string"]], (a, b) => a.startsWith(b)],
    sum: [[["array-number"]], (l) => l.reduce((s, x) => s + x, 0)],
    to_array: [[[]], (v) => (Array.isArray(v) ? v : [v])],
    to_number: [
      [[]],
      (v) =>
        typeof v === "number"
          ? v
          : typeof v === "string" && /^\s*[-+]?(\d[\d_]*\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i.test(v)
            ? Number(v)
            : null,
    ],
    to_string: [
      [[]],
      (v) =>
        typeof v === "string"
          ? v
          : JSON.stringify(v ?? null).replace(/[^\0-~]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")),
    ],
    type: [[[]], typeOf],
    values: [[["object"]], Object.values],
  };
  function call(name, args) {
    if (!Object.prototype.hasOwnProperty.call(FUNCTIONS, name)) throw new Error(`Unknown function: ${name}()`);
    const [spec, does] = FUNCTIONS[name];
    const more = spec[spec.length - 1] === "...";
    const want = /** @type {string[][]} */ (spec.filter((x) => x !== "..."));
    if (more ? args.length < want.length : args.length !== want.length)
      throw new Error(
        `Expected ${more ? "at least " : ""}${want.length} argument${want.length === 1 ? "" : "s"} for function ${name}(), received ${args.length}`,
      );
    want.forEach((types, i) => {
      if (!types.length) return;
      const v = args[i];
      const kind = typeOf(v);
      if (!types.some((t) => t.split("-")[0] === kind)) throw wrongType(name, v, kind, types);
      // the elements of a list: all of one kind
      const inner = types.filter((t) => t.includes("-")).map((t) => t.split("-")[1]);
      if (!inner.length || !v.length) return;
      const kinds = inner.length > 1 && inner.includes(typeOf(v[0])) ? [typeOf(v[0])] : inner;
      const odd = v.find((x) => !kinds.includes(typeOf(x)));
      if (odd !== undefined) throw wrongType(name, odd, PYTHON[typeOf(odd)], types);
    });
    return /** @type {any} */ (does)(...args);
  }

  /* ================================================================ the result */
  function run(node, value) {
    const list = () => {
      const base = run(node.left, value);
      return Array.isArray(base) ? base : null;
    };
    const mapped = (base) => base && base.map((x) => run(node.right, x)).filter((x) => x !== null && x !== undefined);
    switch (node.type) {
      case "self":
        return value;
      case "literal":
        return node.value;
      case "field":
        return typeOf(value) === "object" && Object.prototype.hasOwnProperty.call(value, node.name)
          ? (value[node.name] ?? null)
          : null;
      case "group":
        return run(node.inner, value);
      case "then":
        return run(node.right, run(node.left, value));
      case "index": {
        const base = list();
        return base ? (base[node.n < 0 ? base.length + node.n : node.n] ?? null) : null;
      }
      case "slice":
        return slice(list(), node.parts);
      case "flatten": {
        const base = list();
        return base && base.flat();
      }
      case "map":
        return mapped(list());
      case "values": {
        const base = run(node.left, value);
        return typeOf(base) === "object" ? mapped(Object.values(base)) : null;
      }
      case "filter": {
        const base = list();
        return base && mapped(base.filter((x) => !isFalse(run(node.test, x))));
      }
      case "list":
        return typeOf(value) === "null" ? null : node.items.map((x) => run(x, value) ?? null);
      case "hash":
        return typeOf(value) === "null"
          ? null
          : Object.fromEntries(node.items.map(([k, x]) => [k, run(x, value) ?? null]));
      case "compare": {
        const a = run(node.left, value);
        const b = run(node.right, value);
        if (node.op === "eq") return same(a, b);
        if (node.op === "ne") return !same(a, b);
        const kind = typeOf(a);
        if ((kind !== "number" && kind !== "string") || !["number", "string"].includes(typeOf(b))) return null;
        if (kind !== typeOf(b))
          throw new Error(
            `'${{ lt: "<", gt: ">", lte: "<=", gte: ">=" }[node.op]}' not supported between instances of '${PYTHON[kind]}' and '${PYTHON[typeOf(b)]}'`,
          );
        const o = order(a, b);
        return { lt: o < 0, lte: o <= 0, gt: o > 0, gte: o >= 0 }[node.op];
      }
      case "or": {
        const a = run(node.left, value);
        return isFalse(a) ? run(node.right, value) : a;
      }
      case "and": {
        const a = run(node.left, value);
        return isFalse(a) ? a : run(node.right, value);
      }
      case "not": {
        const v = run(node.inner, value);
        return v !== 0 && isFalse(v);
      }
      case "expref":
        return new Reference(node.inner);
      default:
        return call(
          node.name,
          node.args.map((x) => run(x, value) ?? null),
        );
    }
  }
  /** a[start:end:step], as Python cuts lists */
  function slice(list, [from, to, by]) {
    if (!list) return null;
    const step = by ?? 1;
    if (!step) throw new Error("slice step cannot be zero");
    const n = list.length;
    const clamp = (v, low, high) => Math.min(Math.max(v < 0 ? v + n : v, low), high);
    const out = [];
    if (step > 0) for (let i = clamp(from ?? 0, 0, n), e = clamp(to ?? n, 0, n); i < e; i += step) out.push(list[i]);
    else {
      const e = to === null ? -1 : clamp(to, -1, n - 1);
      for (let i = from === null ? n - 1 : clamp(from, -1, n - 1); i > e; i += step) out.push(list[i]);
    }
    return out;
  }

  IG.jmespath = {
    compile(text) {
      const tree = parse(text);
      return (data) => run(tree, data) ?? null;
    },
    python,
    /** The name of its type in Python. */
    kind: (v) => PYTHON[typeOf(v)],
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
