/* How the AWS CLI writes an answer: --output json, text, table, yaml. The tables are laid out as awscli/table.py does
 * it (sections with a title, scaled to one width, turned on their side when they are wider than the terminal). */
(function (IG) {
  "use strict";
  const { python, kind } = IG.jmespath;
  const scalar = (v) => v === null || v === undefined || typeof v !== "object";
  // what has no value is not in the answer of the service
  const clean = (v) =>
    Array.isArray(v)
      ? v.map(clean)
      : scalar(v)
        ? (v ?? null)
        : Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => x !== undefined)
              .map(([k, x]) => [k, clean(x)]),
          );
  /** The keys of an object: those with a plain value and the others, both sorted. */
  const split = (o) => {
    const keys = Object.keys(o).sort();
    return [keys.filter((k) => scalar(o[k])), keys.filter((k) => !scalar(o[k]))];
  };

  /* ================================================================ text */
  function text(value) {
    const out = [];
    const line = (cells) => out.push(cells.map((c) => python(c)).join("\t") + "\n");
    const list = (items, name) => {
      if (name === undefined) line(items);
      else for (const x of items) line([name.toUpperCase(), x]);
    };
    function write(item, name, columns) {
      if (scalar(item)) return line([item]);
      if (!Array.isArray(item)) {
        const [plain, rest] = split(item);
        const cells = columns ? columns.map((k) => (k in item ? item[k] : "")) : plain.map((k) => item[k]);
        if (cells.length) line(name === undefined ? cells : [name.toUpperCase(), ...cells]);
        const more = columns ? Object.keys(item).filter((k) => !columns.includes(k)).sort() : rest; // prettier-ignore
        for (const k of more) write(item[k], k);
        return;
      }
      if (!item.length) return;
      if (item.some((x) => !scalar(x) && !Array.isArray(x))) {
        const odd = item.find((x) => scalar(x) || Array.isArray(x));
        if (odd !== undefined) throw new Error(`'${kind(odd)}' object has no attribute 'items'`);
        const all = [...new Set(item.flatMap((x) => split(x)[0]))].sort();
        for (const x of item) write(x, name, all);
      } else if (item.some(Array.isArray)) {
        const plain = item.filter(scalar);
        if (plain.length) list(plain, name);
        for (const x of item) if (!scalar(x)) write(x, name);
      } else list(item, name);
    }
    write(value);
    return out.join("");
  }

  /* ================================================================ table */
  const wide = (s) => [...s].reduce((n, c) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u.test(c) ? 2 : 1), 0); // prettier-ignore
  // Python rounds a half to the even number
  const round = (x) => {
    const low = Math.floor(x);
    return x - low === 0.5 ? low + (low % 2) : Math.round(x);
  };
  class Section {
    constructor(title, indent) {
      this.title = title || "";
      this.indent = indent;
      this.headers = [];
      /** @type {string[][]} */
      this.rows = [];
      this.widths = [];
      this.columns = -1;
    }
    fit(cells) {
      cells.forEach((c, i) => (this.widths[i] = Math.max(this.widths[i] || 0, wide(c))));
      if (this.columns < 0) this.columns = cells.length;
    }
    head(names) {
      this.fit(names);
      this.headers = names;
    }
    row(values) {
      const cells = values.map((v) => python(v));
      if (this.columns >= 0 && cells.length !== this.columns)
        throw new Error(`Row should have ${this.columns} elements, instead it has ${cells.length}`);
      this.rows.push(cells);
      this.fit(cells);
    }
    get total() {
      const row = this.widths.reduce((s, w) => s + w + 4, 0) + 2 + 2 * this.indent;
      return Math.max(wide(this.title) + 2 + 2 * this.indent, row);
    }
    scaled(max) {
      const raw = this.widths.map((w) => w + 4);
      const by = max / raw.reduce((s, w) => s + w, 0);
      const out = raw.map((w) => round(by * w));
      let off = out.reduce((s, w) => s + w, 0) - max;
      for (let i = off < 0 ? out.length - 1 : 0; out.length && off;) {
        const step = Math.sign(off);
        out[i] -= step;
        off -= step;
        i = (i + step + out.length) % out.length;
      }
      return out;
    }
  }
  const middle = (s, width, left) => {
    const before = Math.floor(width / 2) - Math.floor(wide(s) / 2) - 1;
    const start = left + " ".repeat(Math.max(0, before)) + s;
    return start + " ".repeat(Math.max(0, width - 1 - left.length - before - wide(s))) + "|";
  };
  const cell = (s, width, left) => {
    const pad = width - (wide(s) + 2 + left.length + 1) >= 0 ? 2 : 0;
    return left + " ".repeat(pad) + s + " ".repeat(Math.max(0, width - left.length - pad - wide(s) - 1)) + "|";
  };
  function table(title, value, columns) {
    const sections = [];
    const last = () => sections[sections.length - 1];
    const open = (name, depth) => sections.push(new Section(name, depth));
    function build(name, item, depth = 0) {
      if (item === null || item === undefined || item === "" || item === 0 || item === false) return false;
      if (typeof item === "object" && !Object.keys(item).length) return false;
      if (name !== null) open(name, depth);
      if (scalar(item)) return true;
      if (!Array.isArray(item)) {
        const [plain, rest] = split(item);
        if (plain.length === 1) last().row([plain[0], item[plain[0]]]);
        else if (plain.length) {
          last().head(plain);
          last().row(plain.map((k) => item[k]));
        }
        for (const k of rest) build(k, item[k], depth + 1);
        return true;
      }
      if (scalar(item[0]) || Array.isArray(item[0])) {
        for (const x of item)
          if (scalar(x)) last().row([x]);
          else if (!Array.isArray(x)) last().row(Object.keys(x));
          else if (x.every(scalar)) last().row(x);
          else build(null, x);
        return true;
      }
      for (const x of item)
        if (Array.isArray(x) && x.length) throw new Error(`list indices must be integers or slices, not ${kind(x[0])}`);
        else if (typeof x === "string" && x) throw new Error("string indices must be integers, not 'str'");
        else if (scalar(x) && x !== "") throw new Error(`'${kind(x)}' object is not iterable`);
      const parts = item.map((x) => split(x || {}));
      const all = (k) => [...new Set(parts.flatMap((p) => p[k]))].sort();
      const [plain, rest] = [all(0), all(1)];
      last().head(plain);
      item.forEach((x, i) => {
        if (i && rest.length) {
          open(name, depth);
          last().head(plain);
        }
        last().row(plain.map((k) => (k in x ? x[k] : "")));
        for (const k of rest) if (k in x) build(k, x[k], depth + 1);
      });
      return true;
    }
    if (!build(title, value)) return "";
    const width = () => Math.max(...sections.map((s) => s.total));
    if (width() > columns)
      // one row under its headers: the headers stand on the left instead
      sections.forEach((s, i) => {
        if (s.rows.length !== 1 || !s.headers.length) return;
        const on = new Section(s.title, s.indent);
        s.headers.forEach((h, k) => on.row([h, s.rows[0][k]]));
        sections[i] = on;
      });
    const max = width();
    const out = ["-".repeat(max)];
    for (const s of sections) {
      const edge = "|".repeat(s.indent);
      const inner = max - 2 * s.indent;
      const line = (x) => out.push(edge + x + edge);
      if (s.title) {
        line(middle(s.title, inner, "|"));
        if (!s.headers.length && !s.rows.length) line(`+${"-".repeat(inner - 2)}+`);
      }
      const widths = s.widths.length ? s.scaled(inner) : [];
      const rule = () => line(widths.map((w, i) => (i ? "" : "+") + "-".repeat(w - (i ? 1 : 2)) + "+").join(""));
      const row = (cells, put) => line(cells.map((c, i) => put(c, widths[i], i ? "" : "|")).join(""));
      if (s.headers.length) {
        rule();
        row(s.headers, middle);
      }
      if (s.rows.length && widths.length) {
        rule();
        for (const cells of s.rows) row(cells, cell);
        rule();
      }
    }
    return out.join("\n") + "\n";
  }

  /* ================================================================ all of them */
  const FORMATS = ["json", "text", "table", "yaml", "yaml-stream"];
  /** title: the name of the operation (DescribeInstances); columns: how wide the terminal is. */
  function print(value, { format, title, columns = 80 }) {
    const v = clean(value);
    if (format === "text") return text(v);
    if (format === "table") return table(title, v, columns);
    if (!scalar(v) && !Array.isArray(v) && !Object.keys(v).length) return ""; // nothing was answered
    if (format === "json") return JSON.stringify(v, null, 4) + "\n";
    return IG.pyYaml(format === "yaml-stream" ? [v] : v, { unicode: true });
  }
  IG.awsPrint = { print, FORMATS };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
