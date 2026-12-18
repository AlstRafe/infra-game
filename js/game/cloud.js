/* What CoreLab asks the Home Page server for (homepage/corelab.py there), and only when the visitor
 * uses it: CoreLab itself stays a set of static files (the PC app and the GitHub Pages copy have no
 * such server, and say so).
 *
 * 端末間の同期 (POST ../_corelab/sync): a sync code holds this browser's progress and its own
 *   missions; syncing reads the code's copy, merges it here (the better result of each mission is kept,
 *   as when a progress file is read) and writes the merged copy back.
 * 解き方の比較 (../_corelab/runs): after a clear, the mission's id, the number of commands and
 *   seconds, and the names of the commands used (never their arguments or anything typed into a
 *   prompt: only names this simulator knows as commands) go in anonymously, and the mission's
 *   numbers come back. Missions written by visitors are never sent. */
(function (IG) {
  "use strict";
  const CODE_KEY = "corelab.sync";
  const COMPARE_KEY = "corelab.compare";
  const CODE = /^[A-HJ-NP-Z2-9]{12}$/;
  // tools whose subcommand says what was done (kubectl get, systemctl restart)
  const MULTI = new Set([
    "kubectl",
    "oc",
    "docker",
    "podman",
    "systemctl",
    "aws",
    "helm",
    "terraform",
    "git",
    "apt",
    "dnf",
  ]);

  const base = () => (typeof location === "undefined" ? "" : new URL("../_corelab/", location.href).href);
  async function call(path, body) {
    const r = await fetch(base() + path, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      credentials: "same-origin",
    });
    let data = null;
    try {
      data = await r.json();
    } catch (e) {
      /* not this server (a static copy of CoreLab) */
    }
    if (!data || typeof data !== "object") throw Object.assign(new Error("offline"), { kind: "offline" });
    if (!r.ok) throw Object.assign(new Error(data.error || String(r.status)), { kind: data.error || "offline" });
    return data;
  }

  const tidy = (code) =>
    String(code || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
  const show = (code) => (code.match(/.{1,4}/g) || []).join("-");

  /* ---------------------------------------------------- sync */
  class Sync {
    constructor(storage, progress, store) {
      this.storage = storage;
      this.progress = progress;
      this.store = store;
      this.at = 0;
    }
    get code() {
      try {
        const c = this.storage && this.storage.getItem(CODE_KEY);
        return c && CODE.test(c) ? c : "";
      } catch (e) {
        return "";
      }
    }
    set code(c) {
      try {
        if (c) this.storage.setItem(CODE_KEY, c);
        else this.storage.removeItem(CODE_KEY);
      } catch (e) {
        /* unavailable */
      }
    }
    doc() {
      return { progress: JSON.parse(this.progress.export()), custom: this.store.list };
    }
    async create() {
      const r = await call("sync", { op: "new", data: this.doc() });
      if (!CODE.test(r.code)) throw Object.assign(new Error("bad code"), { kind: "offline" });
      this.code = r.code;
      this.at = Date.now();
      return r.code;
    }
    /* Use a code made on another device: what it holds and what is here are merged. */
    async join(typed) {
      const code = tidy(typed);
      if (!CODE.test(code)) throw Object.assign(new Error("format"), { kind: "format" });
      this.code = code;
      try {
        return await this.now();
      } catch (e) {
        if (e.kind === "missing") this.code = "";
        throw e;
      }
    }
    async now() {
      const code = this.code;
      if (!code) return null;
      const got = await call("sync", { op: "get", code });
      const d = got.data && typeof got.data === "object" ? got.data : {};
      if (d.progress) this.progress.import(JSON.stringify(d.progress)); // a broken copy is left out
      const added = this.store.merge(d.custom);
      await call("sync", { op: "put", code, data: this.doc() });
      this.at = Date.now();
      return { added };
    }
    async drop() {
      const code = this.code;
      this.code = "";
      if (code) await call("sync", { op: "drop", code }).catch(() => null);
    }
  }

  /* ---------------------------------------------------- comparing solutions */
  /* The command names of a play, in order, repeats folded ("kubectl get", "kubectl get" → one). */
  function route(lines) {
    const out = [];
    for (const line of lines) {
      const words = String(line).trim().split(/\s+/);
      let i = 0;
      while (words[i] === "sudo" || /^\w+=/.test(words[i] || "")) i++;
      const cmd = (words[i] || "").replace(/^.*\//, "");
      if (!/^[a-z0-9][a-z0-9._+-]{0,23}$/.test(cmd) || !IG.commands || !Object.hasOwn(IG.commands, cmd)) continue;
      const sub = words[i + 1] || "";
      const name = MULTI.has(cmd) && /^[a-z][a-z-]{0,23}$/.test(sub) ? `${cmd} ${sub}` : cmd;
      if (out[out.length - 1] !== name) out.push(name);
      if (out.length >= 40) break;
    }
    return out;
  }
  const comparing = (storage) => {
    try {
      return !storage || storage.getItem(COMPARE_KEY) !== "off";
    } catch (e) {
      return true;
    }
  };
  function setComparing(storage, on) {
    try {
      if (on) storage.removeItem(COMPARE_KEY);
      else storage.setItem(COMPARE_KEY, "off");
    } catch (e) {
      /* unavailable */
    }
  }
  /* Send this clear (when the visitor allows it) and read how others did. */
  async function runs(session, send) {
    const m = session.m;
    if (m.custom || m.sandbox) return null;
    if (send && session.result && !session.gaveUp)
      await call("runs", {
        mission: m.id,
        lines: session.lines.length,
        seconds: Math.round(session.result.time),
        route: route(session.lines),
      }).catch(() => null);
    return call("runs?mission=" + encodeURIComponent(m.id));
  }

  IG.cloud = { call, Sync, route, runs, comparing, setComparing, tidy, show, CODE };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
