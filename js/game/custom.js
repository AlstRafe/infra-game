/* 自作ミッション: missions a visitor writes in the mission editor (#/make), kept in this browser and
 * shared as a link (#/share/<data>: the mission itself, compressed, in the address; no server).
 *
 * A mission here is data only, never code: the free lab's world, files put on one of its hosts,
 * setup commands run in the simulator before the start, and objectives of a few kinds checked
 * without regular expressions (a shared link must not be able to stall the page):
 *   ran      a command containing the text was run
 *   file     the file exists (and contains the text, when one is given)
 *   nofile   the file does not exist
 *   active   the service is active
 *   inactive the service is not active
 * The text a visitor writes is shown as they wrote it (it is not translated). DOM-free. */
(function (IG) {
  "use strict";
  const KEY = "corelab.custom.v1";
  const HOME = "/home/operator";
  const HOSTS = ["bastion", "lab-ubuntu", "lab-rhel"];
  const KINDS = ["ran", "file", "nofile", "active", "inactive"];
  const LIMIT = {
    title: 80,
    story: 2000,
    files: 20,
    path: 200,
    text: 20000,
    lines: 50,
    line: 300,
    objectives: 10,
    hint: 300,
    mine: 50,
  };
  const str = (v, max) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").slice(0, max) : "");
  const lines = (v) =>
    (Array.isArray(v) ? v : str(v, LIMIT.lines * (LIMIT.line + 1)).split("\n"))
      .map((l) => str(l, LIMIT.line).trim())
      .filter(Boolean)
      .slice(0, LIMIT.lines);
  const goodPath = (p) => /^\/[^\0]*$/.test(p) && !p.split("/").includes("..");

  /* The mission as far as it has the expected shape (from storage, the editor or a link). */
  function clean(raw) {
    const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const host = (h) => (HOSTS.includes(h) ? h : "bastion");
    const out = {
      v: 1,
      id: /^my-[0-9a-z]{6,16}$/.test(r.id) ? r.id : newId(),
      title: str(r.title, LIMIT.title).trim(),
      story: str(r.story, LIMIT.story).trim(),
      host: host(r.host),
      files: (Array.isArray(r.files) ? r.files : [])
        .map((f) => ({ path: str(f && f.path, LIMIT.path).trim(), text: str(f && f.text, LIMIT.text) }))
        .filter((f) => f.path && goodPath(f.path))
        .slice(0, LIMIT.files),
      setup: lines(r.setup),
      objectives: (Array.isArray(r.objectives) ? r.objectives : [])
        .map((o) => {
          o = o && typeof o === "object" ? o : {};
          return {
            title: str(o.title, LIMIT.title).trim(),
            kind: KINDS.includes(o.kind) ? o.kind : "ran",
            host: host(o.host),
            target: str(o.target, LIMIT.path).trim(),
            text: str(o.text, LIMIT.line).trim(),
            hint: str(o.hint, LIMIT.hint).trim(),
          };
        })
        .slice(0, LIMIT.objectives),
      solution: lines(r.solution),
      par: Number.isInteger(r.par) && r.par >= 30 && r.par <= 7200 ? r.par : 600,
      updated: Number.isFinite(r.updated) ? r.updated : 0,
    };
    return out;
  }
  function newId() {
    return (
      "my-" +
      Math.floor(Math.random() * 36 ** 8)
        .toString(36)
        .padStart(8, "0")
    );
  }

  /* What is missing before the mission can be played: [] when it is ready. */
  function problems(spec) {
    const p = [];
    if (!spec.title) p.push(IG.t("タイトルを入れてください。"));
    if (!spec.objectives.length) p.push(IG.t("目標を 1 つ以上入れてください。"));
    spec.objectives.forEach((o, i) => {
      const n = { n: i + 1 };
      if (!o.title) p.push(IG.t("目標 {n}: 名前を入れてください。", n));
      if (o.kind === "ran" && !o.text) p.push(IG.t("目標 {n}: コマンドに含まれる文字を入れてください。", n));
      if ((o.kind === "file" || o.kind === "nofile") && !(o.target && goodPath(o.target)))
        p.push(IG.t("目標 {n}: / で始まるファイルの場所を入れてください。", n));
      if ((o.kind === "active" || o.kind === "inactive") && !/^[\w@.-]{1,80}$/.test(o.target))
        p.push(IG.t("目標 {n}: サービスの名前を入れてください。", n));
    });
    return p;
  }

  function describe(o) {
    const at = o.host === "bastion" ? "" : ` (${o.host})`;
    if (o.kind === "ran") return IG.t("「{text}」を含むコマンドを実行する", { text: o.text });
    if (o.kind === "nofile") return IG.t("{path} を消す", { path: o.target + at });
    if (o.kind === "inactive") return IG.t("サービス {name} を止める", { name: o.target + at });
    if (o.kind === "active") return IG.t("サービス {name} を動かす", { name: o.target + at });
    return o.text
      ? IG.t("{path} に「{text}」を書く", { path: o.target + at, text: o.text })
      : IG.t("{path} を作る", { path: o.target + at });
  }
  function checker(o) {
    if (o.kind === "ran") return (w, c) => c.lines.some((l) => l.includes(o.text));
    const vfs = (w) => w.hosts[o.host] && w.hosts[o.host].vfs;
    if (o.kind === "nofile") return (w) => !!vfs(w) && !vfs(w).exists(o.target);
    if (o.kind === "active" || o.kind === "inactive")
      return (w) => {
        const h = w.hosts[o.host];
        return !!h && (h.svcState(o.target) === "active") === (o.kind === "active");
      };
    return (w) => {
      const v = vfs(w);
      const t = v && v.exists(o.target) ? v.read(o.target) : null;
      return typeof t === "string" && (!o.text || t.includes(o.text));
    };
  }

  /* The mission object the play screen runs (the free lab's world plus this mission's own files). */
  function toMission(spec) {
    const base = IG.mission("sandbox");
    const story = spec.story ? spec.story.split(/\n\s*\n/).map((p) => p.trim()) : [];
    return {
      id: spec.id,
      custom: true,
      track: null,
      order: 0,
      difficulty: 1,
      par: spec.par,
      xp: 0,
      title: spec.title || IG.t("無題のミッション"),
      summary: (story[0] || "").split("\n")[0],
      story: story.length ? story : [IG.t("目標をすべて達成するとクリアです。")],
      cwd: HOME,
      setup(w, B) {
        base.setup(w, B);
        if (spec.files.length)
          B.files(
            w,
            Object.fromEntries(
              spec.files.map((f) => [f.path, f.text.endsWith("\n") || !f.text ? f.text : f.text + "\n"]),
            ),
            spec.host,
          );
        for (const line of spec.setup)
          try {
            B.sh(w, line, HOME);
          } catch (e) {
            /* a setup line the simulator cannot run is skipped */
          }
      },
      objectives: spec.objectives.map((o) => ({
        title: o.title,
        detail: describe(o),
        hints: o.hint ? [o.hint] : [],
        check: checker(o),
      })),
      solution: spec.solution.slice(),
      debrief: { points: [], commands: [] },
    };
  }

  /* ---------------------------------------------------- kept in this browser */
  class Store {
    constructor(storage) {
      this.storage = storage;
      this.list = [];
      try {
        const raw = storage && storage.getItem(KEY);
        const arr = raw ? JSON.parse(raw) : [];
        if (Array.isArray(arr)) this.list = arr.slice(0, LIMIT.mine).map(clean);
      } catch (e) {
        /* not JSON: start empty */
      }
    }
    save() {
      try {
        this.storage && this.storage.setItem(KEY, JSON.stringify(this.list));
      } catch (e) {
        /* full or unavailable */
      }
    }
    get(id) {
      return this.list.find((s) => s.id === id) || null;
    }
    put(spec) {
      const s = clean(Object.assign({}, spec, { updated: Date.now() }));
      const i = this.list.findIndex((x) => x.id === s.id);
      if (i >= 0) this.list[i] = s;
      else if (this.list.length >= LIMIT.mine) return null;
      else this.list.unshift(s);
      this.save();
      return s;
    }
    remove(id) {
      this.list = this.list.filter((s) => s.id !== id);
      this.save();
    }
    /* Another device's missions (端末間の同期): each mission's newer copy wins; none is deleted. */
    merge(other) {
      if (!Array.isArray(other)) return 0;
      let changed = 0;
      for (const raw of other.slice(0, LIMIT.mine)) {
        const s = clean(raw);
        const i = this.list.findIndex((x) => x.id === s.id);
        if (i < 0 && this.list.length < LIMIT.mine) {
          this.list.push(s);
          changed++;
        } else if (i >= 0 && s.updated > this.list[i].updated) {
          this.list[i] = s;
          changed++;
        }
      }
      if (changed) this.save();
      return changed;
    }
    mission(id) {
      const s = this.get(id);
      return s ? toMission(s) : null;
    }
  }

  /* ---------------------------------------------------- shared as a link */
  const toB64url = (bytes) => {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const fromB64url = (s) => {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  /* Read piece by piece: a short link that unpacks into a huge text stops at the limit, and a broken one is no
     error in Firefox's console */
  async function through(bytes, stream, limit = Infinity) {
    const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
    const parts = [];
    let size = 0;
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      parts.push(r.value);
      size += r.value.length;
      if (size > limit) {
        await reader.cancel();
        throw new RangeError("too long");
      }
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }
  /* "z" + deflate-raw where the browser has CompressionStream, else "j" + the JSON as it is */
  async function encode(spec) {
    const s = clean(spec);
    delete s.updated;
    const bytes = new TextEncoder().encode(JSON.stringify(s));
    if (typeof CompressionStream === "function")
      return "z" + toB64url(await through(bytes, new CompressionStream("deflate-raw")));
    return "j" + toB64url(bytes);
  }
  async function decode(text) {
    try {
      const kind = text[0];
      if (text.length > 200000 || !/^[zj][\w-]+$/.test(text)) return null;
      let bytes = fromB64url(text.slice(1));
      if (kind === "z") {
        if (typeof DecompressionStream !== "function") return null;
        bytes = await through(bytes, new DecompressionStream("deflate-raw"), 400000);
      }
      if (bytes.length > 400000) return null;
      const s = clean(JSON.parse(new TextDecoder().decode(bytes)));
      s.updated = 0;
      return s;
    } catch (e) {
      return null;
    }
  }

  IG.custom = { KEY, HOSTS, KINDS, LIMIT, clean, problems, describe, toMission, Store, encode, decode, newId };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
