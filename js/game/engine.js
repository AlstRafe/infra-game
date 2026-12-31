/* Game layer: tracks, mission registry, play sessions (objective checks, hints, scoring),
 * career progress (XP, ranks, badges) persisted through an injected storage. DOM-free. */
(function (IG) {
  "use strict";
  const U = IG.util;

  // name: track title · short: tight spaces · label: the product name (filters, dictionary)
  IG.tracks = [
    {
      id: "basics",
      name: IG.t("Linux 基礎"),
      short: "Linux",
      label: "Linux",
      color: "#8fa3b8",
      blurb: IG.t("端末操作・権限・ディスク・サービス・ファイアウォール"),
    },
    {
      id: "docker",
      name: "Docker",
      short: "Docker",
      label: "Docker",
      color: "#2496ed",
      blurb: IG.t("コンテナの起動・ビルド・Compose"),
    },
    {
      id: "harbor",
      name: "Harbor",
      short: "Harbor",
      label: "Harbor",
      color: "#4cae4c",
      blurb: IG.t("レジストリ・脆弱性スキャン・pull 認証"),
    },
    {
      id: "k8s",
      name: "Kubernetes",
      short: "K8s",
      label: "Kubernetes",
      color: "#4f7cf0",
      blurb: IG.t("Pod・Service・ロールアウト・ノード障害"),
    },
    {
      id: "ocp",
      name: "OpenShift",
      short: "OCP",
      label: "OpenShift",
      color: "#e5484d",
      blurb: IG.t("プロジェクト・Route・SCC"),
    },
    {
      id: "aws",
      name: "AWS",
      short: "AWS",
      label: "AWS",
      color: "#f5a524",
      blurb: IG.t("EKS 接続・セキュリティグループ・S3"),
    },
  ];
  IG.ranks = [
    { xp: 0, name: IG.t("見習いオペレーター"), en: "Trainee" },
    { xp: 300, name: IG.t("ジュニアオペレーター"), en: "Junior Operator" },
    { xp: 900, name: IG.t("オペレーター"), en: "Operator" },
    { xp: 1800, name: "SRE", en: "Site Reliability Engineer" },
    { xp: 3000, name: IG.t("シニア SRE"), en: "Senior SRE" },
    { xp: 4500, name: IG.t("プラットフォームアーキテクト"), en: "Platform Architect" },
    { xp: 6500, name: IG.t("インフラレジェンド"), en: "Infra Legend" },
  ];
  IG.badges = {
    first: { name: IG.t("初出動"), desc: IG.t("最初のミッションをクリア") },
    flawless: { name: IG.t("ノーヒント"), desc: IG.t("ヒントなしで ★3 クリア") },
    speed: { name: IG.t("神速対応"), desc: IG.t("目標時間の半分以内でクリア") },
    basics: { name: IG.t("ターミナル使い"), desc: IG.t("Linux 基礎トラックを完走") },
    docker: { name: IG.t("コンテナ職人"), desc: IG.t("Docker トラックを完走") },
    harbor: { name: IG.t("ハーバーマスター"), desc: IG.t("Harbor トラックを完走") },
    k8s: { name: IG.t("クラスタの航海士"), desc: IG.t("Kubernetes トラックを完走") },
    ocp: { name: IG.t("OpenShift パイロット"), desc: IG.t("OpenShift トラックを完走") },
    aws: { name: IG.t("クラウドレンジャー"), desc: IG.t("AWS トラックを完走") },
    all: { name: IG.t("データセンター完成"), desc: IG.t("全ミッションをクリア") },
  };
  IG.missions = [];
  IG.registerMission = (m) => {
    const defaults = { difficulty: 1, par: 300, xp: 100, objectives: [], debrief: { points: [], commands: [] } };
    IG.missions.push(Object.assign({}, defaults, IG.i18n.deep(m)));
  };
  IG.missionsOf = (track) => IG.missions.filter((m) => m.track === track).sort((a, b) => a.order - b.order);
  // a mission written in the mission editor (js/game/custom.js) is looked up there, not listed here
  IG.mission = (id) =>
    IG.missions.find((m) => m.id === id) || (IG.customStore ? IG.customStore.mission(id) : undefined);

  /* ------------------------------------------------------------ mission-building helpers */
  IG.build = {
    cluster(w, o) {
      const c = w.addCluster(new IG.k8s.Cluster(w, o));
      if (o.context !== false)
        w.addContext(o.contextName || o.name, o.name, o.ns || "default", o.user || "admin", o.current !== false);
      return c;
    },
    deploy(name, ns, o = {}) {
      const labels = o.labels || { app: name };
      const c = { name: o.container || name, image: o.image };
      if (o.port) c.ports = [{ containerPort: o.port }];
      if (o.env)
        c.env = Object.entries(o.env).map(([k, v]) =>
          typeof v === "object" ? Object.assign({ name: k }, v) : { name: k, value: String(v) },
        );
      if (o.envFrom) c.envFrom = o.envFrom;
      if (o.resources) c.resources = o.resources;
      if (o.readiness) c.readinessProbe = o.readiness;
      const spec = { containers: [c] };
      if (o.pullSecrets) spec.imagePullSecrets = o.pullSecrets.map((n) => ({ name: n }));
      return {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: Object.assign(
          { name, namespace: ns, labels: Object.assign({}, labels) },
          o.annotations ? { annotations: o.annotations } : {},
        ),
        spec: {
          replicas: o.replicas ?? 1,
          selector: { matchLabels: Object.assign({}, o.selector || labels) },
          template: { metadata: { labels: Object.assign({}, labels) }, spec },
        },
      };
    },
    svc(name, ns, o = {}) {
      return {
        apiVersion: "v1",
        kind: "Service",
        metadata: { name, namespace: ns, labels: { app: name } },
        spec: Object.assign({
          type: o.type || "ClusterIP",
          selector: o.selector || { app: name },
          ports: [
            {
              name: o.portName || "http",
              port: o.port || 80,
              targetPort: o.targetPort ?? o.port ?? 80,
              protocol: "TCP",
            },
          ],
        }),
      };
    },
    route(name, ns, o = {}) {
      const r = {
        apiVersion: "route.openshift.io/v1",
        kind: "Route",
        metadata: { name, namespace: ns, labels: { app: name } },
        spec: { to: { kind: "Service", name: o.service || name } },
      };
      if (o.host) r.spec.host = o.host;
      if (o.tls) r.spec.tls = { termination: "edge", insecureEdgeTerminationPolicy: "Redirect" };
      return r;
    },
    yaml(obj) {
      const c = U.clone(obj);
      if (c.metadata) {
        for (const k of ["creationTimestamp", "uid", "resourceVersion", "generation"]) delete c.metadata[k];
      }
      return IG.yaml.stringify(c);
    },
    // Run shell commands during setup (e.g. `docker compose up -d`) on a throwaway shell.
    sh(w, line, cwd) {
      const s = new IG.Shell(w);
      if (cwd) s.frame.cwd = cwd;
      return s.exec(line);
    },
    apply(cluster, ...objs) {
      for (const o of objs) cluster.apply(IG.util.clone(o), o.metadata.namespace || "default");
    },
    files(w, files, host = "bastion") {
      for (const [p, c] of Object.entries(files))
        w.hosts[host].vfs.write(p, typeof c === "string" ? c : c.content || "", {
          mkdirs: true,
          size: typeof c === "string" ? undefined : c.size,
        });
    },
  };

  /* A command (and the start of a session) is one moment, moved only by what it waits for (sleep): played again it
   * makes the same ids, names and times. */
  function inOneMoment(what) {
    const { clock } = IG;
    const { now: tick, offset: from } = clock;
    const at = clock.now();
    clock.now = () => at + clock.offset - from;
    try {
      return what(at);
    } finally {
      clock.now = tick;
    }
  }

  /* ------------------------------------------------------------ session */
  /** Of the inputs of a session: a whole command, no answer to one. */
  const isCommand = (x) => !!x.complete && !x.answer && !!x.line.trim();
  class Session {
    constructor(mission) {
      this.m = mission;
      inOneMoment((at) => this.begin(mission, at));
    }
    begin(mission, at) {
      // a mission may pick its fault from the clock (missions/chaos.js): replays start at the same time
      this.createdAt = at;
      const w = (this.world = new IG.World());
      w.seed = this.createdAt; // what a mission picks at random comes from this (missions/chaos.js)
      w.bootstrap = true;
      mission.setup(w, IG.build);
      w.reconcile();
      w.bootstrap = false;
      if (IG.Monitor) {
        w.monitor = new IG.Monitor(w);
        w.monitor.start();
      }
      this.shell = new IG.Shell(w);
      if (mission.cwd) this.shell.frame.cwd = mission.cwd;
      // a mission whose hints or answers use jq: fetch the real one now, so it is ready by the first jq
      if (IG.jqWasm && /\bjq\b/.test(JSON.stringify([mission.hints, mission.objectives, mission.solution])))
        IG.jqWasm.start();
      if (IG.kubeDocs) IG.kubeDocs.start(w); // the texts of kubectl explain and --help
      this.lines = [];
      this.done = mission.objectives.map(() => false);
      this.doneAt = mission.objectives.map(() => null);
      this.doneLine = mission.objectives.map(() => 0);
      this.hintsShown = mission.objectives.map(() => 0);
      this.hintsUsed = 0;
      this.answersShown = mission.objectives.map(() => false);
      // everything that was done, with its time, so the session can be played again up to any point (巻き戻し): lines
      // typed ({line}), files saved in the editor ({save}), the editor closed ({close}), a question left without an
      // answer until its time was over ({late})
      this.inputs = [];
      this.rewinds = 0;
      this.startedAt = IG.clock.now();
      this.completed = false;
      this.gaveUp = false;
      this.result = null;
    }
    ctx() {
      const self = this;
      return {
        ran: (re) => self.lines.some((l) => re.test(l)),
        ranAfter: (re, after) => self.lines.slice(after).some((l) => re.test(l)),
        ranSince: (objIndex, re) =>
          self.done[objIndex] && self.lines.slice(self.doneLine[objIndex]).some((l) => re.test(l)),
        order: (reA, reB) => {
          const a = self.lines.findIndex((l) => reA.test(l));
          return a >= 0 && self.lines.slice(a + 1).some((l) => reB.test(l));
        },
        http: (pred) => self.world.httpLog.some(pred),
        lastHttp: (pred) => {
          const l = self.world.httpLog.filter(pred);
          return l[l.length - 1];
        },
        file: (path, host = "bastion") => self.world.hosts[host].vfs.read(path),
        cluster: (name) => (name ? self.world.clusters[name] : Object.values(self.world.clusters)[0]),
        lines: self.lines,
      };
    }
    run(line) {
      return this.go(() => {
        const { repl } = this.shell;
        const words = String(line);
        const input = { line: words, answer: !!(repl && repl.question), secret: !!(repl && repl.hidden) };
        const res = this.shell.exec(line);
        const complete = !res.incomplete;
        if (complete && words.trim() && !input.answer && !IG.keyName(line)) this.lines.push(words.trim());
        return [res, { ...input, complete }];
      });
    }
    /** The editor that a command has opened is closed: the command goes on. Returns the same as run. */
    closeEditor() {
      return this.go(() => [this.shell.closeEditor(), { close: true }]);
    }
    /** Nobody has answered the question on the screen in time (read -t, timeout). Returns the same as run. */
    timeUp() {
      return this.go(() => [this.shell.late(), { late: true }]);
    }
    /** what() gives the shell something to do: returns [what it answered, what to remember of it]. */
    go(what) {
      return inOneMoment((at) => {
        // what the clusters have done by themselves since the last command comes before this one
        for (const c of Object.values(this.world.clusters)) c.catchUp();
        const [res, input] = what();
        this.inputs.push({ ...input, at });
        if (res.incomplete) return { res, newly: [], completed: false };
        // ANSI colour codes are for the terminal view only; checks and tests see plain text
        if (res.out) res.out = res.out.replace(/\x1b\[[\d;]*m(\x1b\[K)?/g, "");
        this.world.reconcile();
        const newly = this.evaluate();
        return { res, newly, completed: this.completed && newly.includes("complete") };
      });
    }
    evaluate() {
      const newly = [];
      if (this.completed) return newly;
      const ctx = this.ctx();
      this.m.objectives.forEach((o, i) => {
        if (this.done[i]) return;
        let pass;
        try {
          pass = !!o.check(this.world, ctx);
        } catch (e) {
          pass = false;
        }
        if (pass) {
          this.done[i] = true;
          this.doneAt[i] = IG.clock.now();
          this.doneLine[i] = this.lines.length;
          newly.push(i);
        }
      });
      if (this.m.objectives.length && this.done.every(Boolean)) {
        this.completed = true;
        this.finish();
        newly.push("complete");
      }
      return newly;
    }
    /* A file saved in the editor that a command has opened (vi, crontab -e, kubectl edit...). The command goes on when
     * the editor is closed. Throws when the file cannot be written. */
    saveFile(req, text) {
      const host = req.on || this.world.hosts[req.host || this.shell.host.name];
      const exists = host.vfs.exists(req.path);
      host.vfs.write(
        req.path,
        text,
        exists || !req.owner ? {} : { owner: req.owner, group: req.group, mode: 0o666 & ~(req.umask ?? 0o002) },
      );
      req.written = true;
      this.inputs.push({ save: text, at: IG.clock.now() });
      this.world.reconcile();
    }
    // How many commands can be taken back: none once the mission is over
    canRewind() {
      return !this.completed && this.inputs.some(isCommand);
    }
    /* 巻き戻し: a new session in which everything up to the last command is played again at the times it
     * was first run (names and ages come out the same), files saved in the editor included. What was answered to a
     * command goes with it. Hints seen and the time spent stay as they were. Returns { session, undone } or null. */
    rewind() {
      if (!this.canRewind()) return null;
      let start = this.inputs.findLastIndex(isCommand);
      const undone = this.inputs[start].line.replace("\x04", "Ctrl+D").replace("\x03", "Ctrl+C");
      while (start > 0 && this.inputs[start - 1].complete === false) start--;
      const clock = IG.clock;
      const { now: realNow, offset } = clock;
      let fake = this.createdAt;
      clock.now = () => fake;
      let next;
      try {
        next = new Session(this.m);
        next.startedAt = this.startedAt;
        for (let k = 0; k < start; k++) {
          const x = this.inputs[k];
          fake = x.at;
          if (x.close) next.closeEditor();
          else if (x.late) next.timeUp();
          else if (x.save === undefined) next.run(x.line);
          else next.saveFile(next.shell.editing.req, x.save);
        }
      } finally {
        Object.assign(clock, { now: realNow, offset });
      }
      next.hintsShown = this.hintsShown.slice();
      next.hintsUsed = this.hintsUsed;
      next.answersShown = this.answersShown.slice();
      next.rewinds = this.rewinds + 1;
      return { session: next, undone };
    }
    /* The last step of the staged hints: the model answer's commands for this objective, found by
     * playing the reference solution in a fresh world and noting where each objective clears. */
    answerFor(i) {
      if (!this.m.objectives[i]) return null;
      if (!this.answerSteps) {
        const clock = IG.clock;
        const realNow = clock.now;
        let fake = this.createdAt; // the same world as this one (a fault picked by time is the same)
        clock.now = () => fake;
        const steps = this.m.objectives.map(() => []);
        try {
          const s = new Session(this.m);
          let from = 0;
          const all = [];
          (this.m.solution || []).forEach((step, k) => {
            fake += 15e3; // let rollouts and containers settle between commands, as the tests do
            const cmd = typeof step === "function" ? step(s.world) : step;
            all.push(cmd);
            const before = s.done.slice();
            s.run(cmd);
            const slice = all.slice(from, k + 1);
            s.done.forEach((d, j) => {
              if (d && !before[j]) {
                steps[j] = slice; // two objectives cleared by one command share its steps
                from = k + 1;
              }
            });
          });
        } catch (e) {
          /* no solution for this mission: nothing to show */
        } finally {
          clock.now = realNow;
        }
        this.answerSteps = steps;
      }
      return this.answerSteps[i];
    }
    showAnswer(i) {
      const a = this.answerFor(i);
      if (!a || !a.length || this.answersShown[i]) return a;
      this.answersShown[i] = true;
      if (!this.completed) this.hintsUsed += 2; // the answer itself: as much as two hints
      return a;
    }
    hint(i) {
      const o = this.m.objectives[i];
      const n = this.hintsShown[i];
      if (!o || n >= o.hints.length) return null;
      this.hintsShown[i]++;
      if (!this.completed) this.hintsUsed++;
      return o.hints[n];
    }
    elapsed() {
      return Math.round(((this.result ? this.result.endedAt : IG.clock.now()) - this.startedAt) / 1000);
    }
    finish() {
      const time = Math.round((IG.clock.now() - this.startedAt) / 1000);
      let stars = 3;
      if (this.hintsUsed > 0) stars--;
      if (this.hintsUsed > 2 || time > this.m.par) stars--;
      stars = Math.max(1, stars);
      if (this.gaveUp) stars = 0;
      this.result = {
        stars,
        time,
        hints: this.hintsUsed,
        xp: stars ? Math.round(this.m.xp * (0.5 + stars / 6)) : 0,
        endedAt: IG.clock.now(),
        fast: time <= this.m.par / 2,
        rewound: this.rewinds > 0,
      };
      return this.result;
    }
    giveUp() {
      this.gaveUp = true;
    }
    solution() {
      return (this.m.solution || []).map((s) => (typeof s === "function" ? s(this.world) : s));
    }
  }
  IG.Session = Session;

  /* ------------------------------------------------------------ progress */
  const KEY = "corelab.progress.v2";
  class Progress {
    constructor(storage) {
      this.storage = storage;
      this.data = { xp: 0, missions: {}, badges: [], seenIntro: false, created: Date.now() };
      try {
        const raw = storage && storage.getItem(KEY);
        if (raw) Object.assign(this.data, Progress.clean(JSON.parse(raw)));
      } catch (e) {
        /* storage unavailable or not JSON: start fresh */
      }
    }
    /* What is kept in storage, as far as it has the expected shape: a hand-edited, half-written or
     * old-version value must not stop the page (a null `missions` broke the home screen). Fields of
     * the wrong type, and unknown ones, are dropped; each record must be an object. */
    static clean(raw) {
      const out = {};
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
      const records = (m) => {
        const o = {};
        if (!m || typeof m !== "object" || Array.isArray(m)) return o;
        for (const [k, r] of Object.entries(m))
          if (r && typeof r === "object" && !Array.isArray(r) && !["__proto__", "constructor", "prototype"].includes(k))
            o[k] = r;
        return o;
      };
      if (Number.isFinite(raw.xp) && raw.xp >= 0) out.xp = raw.xp;
      if ("missions" in raw) out.missions = records(raw.missions);
      if ("drills" in raw) out.drills = records(raw.drills);
      if ("exams" in raw) out.exams = records(raw.exams);
      if (Array.isArray(raw.badges)) out.badges = raw.badges.filter((b) => typeof b === "string");
      if (typeof raw.seenIntro === "boolean") out.seenIntro = raw.seenIntro;
      if (Number.isFinite(raw.created)) out.created = raw.created;
      if (Number.isFinite(raw.reset)) out.reset = raw.reset;
      // the study loop (js/game/study.js): spaced-repetition boxes and the daily streak
      if ("srs" in raw) {
        out.srs = {};
        for (const [k, r] of Object.entries(records(raw.srs)))
          if (Number.isInteger(r.box) && r.box >= 1 && r.box <= 5 && Number.isFinite(r.due))
            out.srs[k] = { box: r.box, due: r.due };
      }
      // the best shift of each length (js/game/shift.js)
      if ("shifts" in raw) {
        out.shifts = {};
        for (const [k, r] of Object.entries(records(raw.shifts)))
          if (/^\d{1,3}$/.test(k) && [r.fixed, r.mean].every((n) => Number.isInteger(n) && n >= 0))
            out.shifts[k] = { fixed: r.fixed, mean: r.mean, ...(Number.isFinite(r.last) ? { last: r.last } : {}) };
      }
      const d = raw.daily;
      if (d && typeof d === "object" && !Array.isArray(d)) {
        const n = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
        out.daily = {
          last: /^\d{4}-\d\d-\d\d$/.test(d.last) ? d.last : "",
          streak: n(d.streak),
          best: n(d.best),
          days: n(d.days),
        };
      }
      if (Number.isInteger(raw.learnt) && raw.learnt >= 0) out.learnt = raw.learnt;
      if ("history" in raw && Array.isArray(raw.history))
        out.history = raw.history.filter(
          (h) => h && typeof h === "object" && typeof h.id === "string" && Array.isArray(h.lines),
        );
      return out;
    }
    save() {
      try {
        this.storage && this.storage.setItem(KEY, JSON.stringify(this.data));
      } catch (e) {
        /* ignore */
      }
    }
    /* The time of the reset stays with the record: the account (the portal's homepage/accountsync.py) then drops what
     * another device still has from before it, instead of bringing it back. */
    reset() {
      this.data = { xp: 0, missions: {}, badges: [], seenIntro: true, created: Date.now(), reset: Date.now() };
      this.save();
    }
    stars(id) {
      return (this.data.missions[id] || {}).stars || 0;
    }
    cleared(id) {
      return this.stars(id) > 0;
    }
    /* How far the player has come in a track: what is cleared, and the mission after it. Every mission opens at any
     * time; this only says which ones the front page rings and a shift draws from. */
    reached(m) {
      if (this.cleared(m.id)) return true;
      const list = IG.missionsOf(m.track);
      const i = list.indexOf(m);
      return i <= 0 || this.cleared(list[i - 1].id);
    }
    rank(xp = this.data.xp) {
      let idx = 0;
      IG.ranks.forEach((r, i) => {
        if (xp >= r.xp) idx = i;
      });
      const cur = IG.ranks[idx],
        next = IG.ranks[idx + 1];
      return { idx, cur, next, pct: next ? Math.round(((xp - cur.xp) / (next.xp - cur.xp)) * 100) : 100 };
    }
    record(m, result) {
      const prev = this.data.missions[m.id] || { stars: 0, xp: 0 };
      const before = this.rank();
      const gain = Math.max(0, result.xp - (prev.xp || 0));
      this.data.missions[m.id] = {
        stars: Math.max(prev.stars || 0, result.stars),
        xp: Math.max(prev.xp || 0, result.xp),
        best: Math.min(prev.best || Infinity, result.time),
        plays: (prev.plays || 0) + 1,
        last: Date.now(),
      };
      this.data.xp += gain;
      const newBadges = [];
      const give = (id) => {
        if (!this.data.badges.includes(id)) {
          this.data.badges.push(id);
          newBadges.push(id);
        }
      };
      if (result.stars > 0) give("first");
      if (result.stars === 3 && result.hints === 0) give("flawless");
      if (result.fast && result.stars > 0) give("speed");
      if (IG.missionsOf(m.track).every((x) => this.cleared(x.id))) give(m.track);
      // the free lab has no objectives and is never cleared, so it does not count
      if (IG.missions.every((x) => x.sandbox || this.cleared(x.id))) give("all");
      if (result.rewound && result.stars > 0) give("rewind");
      if (IG.studyBadges) newBadges.push(...IG.studyBadges(this));
      this.save();
      const after = this.rank();
      return { gain, newBadges, rankUp: after.idx > before.idx ? after.cur : null };
    }
    /* A backup of the progress as a file (書き出す), and reading one back (読み込む), e.g. on another
     * device. Reading merges: the better result of each mission, drill and exam is kept, so nothing
     * already earned here is lost; XP is worked out again from the merged results. */
    export() {
      const doc = { app: "corelab", version: 2, exported: new Date(IG.clock.now()).toISOString(), progress: this.data };
      return JSON.stringify(doc, null, 2) + "\n";
    }
    import(text) {
      let doc;
      try {
        doc = JSON.parse(text);
      } catch (e) {
        return { error: "json" };
      }
      const d = doc && doc.app === "corelab" ? doc.progress : null;
      const isMap = (x) => x == null || (typeof x === "object" && !Array.isArray(x));
      if (!d || typeof d.xp !== "number" || !isMap(d.missions) || !Array.isArray(d.badges || []))
        return { error: "format" };
      if (![d.drills, d.exams].every(isMap)) return { error: "format" };
      const mine = this.data;
      const num = (v, dflt = 0) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
      const merge = (into, from, best) => {
        for (const [k, r] of Object.entries(from || {})) {
          if (!r || typeof r !== "object" || ["__proto__", "constructor", "prototype"].includes(k)) continue;
          const a = into[k] || {};
          into[k] = Object.assign({}, a, {
            plays: Math.max(num(a.plays), num(r.plays)),
            last: Math.max(num(a.last), num(r.last)),
          });
          if (best === "time") {
            into[k].stars = Math.min(3, Math.max(num(a.stars), num(r.stars)));
            into[k].xp = Math.max(num(a.xp), num(r.xp));
            into[k].best = Math.min(num(a.best, Infinity), num(r.best, Infinity));
            if (!Number.isFinite(into[k].best)) delete into[k].best;
          } else {
            into[k].best = Math.max(num(a.best), num(r.best));
            into[k].passed = !!(a.passed || r.passed);
            if (a.timed || r.timed) into[k].timed = true;
          }
        }
        return into;
      };
      merge(mine.missions, d.missions, "time");
      if (d.drills) mine.drills = merge(mine.drills || {}, d.drills, "score");
      if (d.exams) mine.exams = merge(mine.exams || {}, d.exams, "score");
      // study loop: keep the longer streak record and every question still being reviewed
      const extra = Progress.clean(d);
      if (extra.srs) mine.srs = Object.assign({}, extra.srs, mine.srs || {});
      if (extra.daily) {
        const a = mine.daily || { last: "", streak: 0, best: 0, days: 0 };
        const b = extra.daily;
        const newer = b.last > a.last ? b : a;
        mine.daily = {
          last: newer.last,
          streak: newer.streak,
          best: Math.max(a.best, b.best),
          days: Math.max(a.days, b.days),
        };
      }
      for (const [k, r] of Object.entries(extra.shifts || {})) {
        const all = (mine.shifts = mine.shifts || {});
        const a = all[k];
        const last = Math.max((a && a.last) || 0, r.last || 0);
        if (!a || r.fixed > a.fixed || (r.fixed === a.fixed && r.mean < a.mean)) all[k] = { ...r };
        if (last) all[k].last = last;
      }
      mine.learnt = Math.max(mine.learnt || 0, extra.learnt || 0);
      if (extra.history) {
        const seen = new Set((mine.history || []).map((h) => `${h.id}@${h.at}`));
        mine.history = (mine.history || [])
          .concat(extra.history.filter((h) => !seen.has(`${h.id}@${h.at}`)))
          .sort((x, y) => (y.at || 0) - (x.at || 0))
          .slice(0, Progress.HISTORY_MAX);
      }
      const known = new Set(Object.keys(IG.badges));
      for (const b of d.badges || []) if (known.has(b) && !mine.badges.includes(b)) mine.badges.push(b);
      mine.seenIntro = true;
      mine.created = Math.min(num(mine.created, Date.now()), num(d.created, Date.now()));
      mine.xp = Math.max(mine.xp, Progress.xpOf(mine));
      this.save();
      return { cleared: IG.missions.filter((m) => this.cleared(m.id)).length, xp: mine.xp };
    }
    // XP the results are worth: each mission's best, and the first pass of each drill and exam
    static xpOf(data) {
      let xp = 0;
      for (const r of Object.values(data.missions || {})) xp += Number(r.xp) || 0;
      for (const [key, r] of Object.entries(data.drills || {}))
        if (r.passed && IG.drillXp) xp += IG.drillXp(key.split(":")[1].startsWith("#") ? null : key.split(":")[1]);
      for (const r of Object.values(data.exams || {})) if (r.passed && IG.examXp) xp += IG.examXp;
      return xp;
    }
    trackProgress(track) {
      const list = IG.missionsOf(track);
      return { done: list.filter((m) => this.cleared(m.id)).length, total: list.length };
    }
  }
  Progress.HISTORY_MAX = 100; // past mission plays kept for the history export
  IG.Progress = Progress;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
