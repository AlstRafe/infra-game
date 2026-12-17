/* Study loop on top of the learning layer (js/game/learn.js), DOM-free:
 *   - question ids: "<topic>:<unit ref>:<index>" (stable, whatever the language)
 *   - spaced repetition (Leitner boxes): a question answered wrong comes back after 1, 2, 4, 8, 16 days
 *   - the daily set: five questions picked from the date (the same for everyone that day), and the streak
 *   - roadmaps: a certification's units, missions and mock exam in study order, with progress
 *   - full-text search over missions, questions, certifications and commands
 * Progress keeps: data.srs { qid: { box, due } }, data.daily { last, streak, best, days }. */
(function (IG) {
  "use strict";

  /* ------------------------------------------------------------ question ids */
  let byId = null; // qid → { q, topic, unit }
  let idOf = null; // question object → qid
  function index() {
    if (byId) return;
    byId = new Map();
    idOf = new Map();
    for (const topic of IG.drillTopics())
      for (const unit of IG.drillUnits(topic))
        unit.qs.forEach((q, i) => {
          const id = `${IG.unitRef(topic, unit)}:${i}`;
          byId.set(id, { q, topic, unit });
          idOf.set(q, id);
        });
  }
  IG.qid = (q) => (index(), idOf.get(q) || null);
  IG.question = (id) => (index(), byId.get(String(id)) || null);
  IG.allQuestions = () => (index(), [...byId.entries()].map(([id, v]) => Object.assign({ id }, v)));

  /* ------------------------------------------------------------ days (the visitor's own calendar) */
  const pad = (n) => String(n).padStart(2, "0");
  IG.dayKey = (t = IG.clock.now()) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  // whole days from 1970-01-01 to a "YYYY-MM-DD" (calendar arithmetic, no time zone)
  const dayNum = (key) => {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(key));
    return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 864e5) : NaN;
  };
  IG.dayNum = dayNum;

  // a small seeded generator, so the daily set is the same on every device that day
  function seeded(text) {
    let h = 2166136261;
    for (const ch of String(text)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return () => {
      h += 0x6d2b79f5;
      let t = h;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  IG.seeded = seeded;

  /* ------------------------------------------------------------ spaced repetition */
  IG.SRS_DAYS = [1, 2, 4, 8, 16]; // box 1..5 → days until asked again; right in box 5 = learnt
  const P = IG.Progress.prototype;
  P.srs = function () {
    return (this.data.srs = this.data.srs || {});
  };
  // Every answer of a drill, exam, review or daily set goes through here.
  P.srsAnswer = function (q, correct, today = IG.dayKey()) {
    const id = IG.qid(q);
    if (!id) return null;
    const s = this.srs();
    const cur = s[id];
    if (!correct) s[id] = { box: 1, due: dayNum(today) + IG.SRS_DAYS[0] };
    else if (cur) {
      if (cur.box >= IG.SRS_DAYS.length) {
        delete s[id];
        this.data.learnt = (this.data.learnt || 0) + 1;
        return "learnt";
      }
      s[id] = { box: cur.box + 1, due: dayNum(today) + IG.SRS_DAYS[cur.box] };
    }
    return s[id] || null;
  };
  P.srsDue = function (today = IG.dayKey()) {
    const n = dayNum(today);
    return Object.entries(this.srs())
      .filter(([id, r]) => r.due <= n && IG.question(id))
      .sort((a, b) => a[1].due - b[1].due || a[1].box - b[1].box)
      .map(([id]) => id);
  };
  P.srsCount = function () {
    return Object.keys(this.srs()).filter((id) => IG.question(id)).length;
  };

  /* ------------------------------------------------------------ runs that are not a drill or an exam */
  function mk(id, rnd) {
    const v = IG.question(id);
    const order = v.q.c ? v.q.c.map((_, i) => i) : null;
    if (order)
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    return { q: v.q, topic: v.topic, order };
  }
  IG.SRS_MAX = 20;
  IG.srsRun = (progress, rnd = Math.random, today = IG.dayKey()) => {
    const due = progress.srsDue(today).slice(0, IG.SRS_MAX);
    if (!due.length) return null;
    return new IG.Run(
      due.map((id) => mk(id, rnd)),
      { kind: "srs", key: "srs", title: IG.t("今日の復習"), pass: IG.DRILL_PASS, practice: true },
    );
  };
  IG.DAILY_SIZE = 5;
  // Five questions for the day: one per topic as far as they go, levels 1-4 and the exam packs
  IG.dailyIds = (today = IG.dayKey()) => {
    const rnd = seeded("corelab-daily:" + today);
    const topics = IG.drillTopics();
    const start = Math.floor(rnd() * topics.length);
    const ids = [];
    for (let k = 0; ids.length < IG.DAILY_SIZE && k < topics.length * 3; k++) {
      const topic = topics[(start + k) % topics.length];
      const units = IG.drillUnits(topic).filter((u) => !u.n || u.n <= 4);
      const unit = units[Math.floor(rnd() * units.length)];
      const i = Math.floor(rnd() * unit.qs.length);
      const id = `${IG.unitRef(topic, unit)}:${i}`;
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  };
  IG.dailyRun = (rnd = Math.random, today = IG.dayKey()) =>
    new IG.Run(
      IG.dailyIds(today).map((id) => mk(id, rnd)),
      { kind: "daily", key: "daily", day: today, title: IG.t("今日の 5 問"), pass: 0, practice: true },
    );

  /* ------------------------------------------------------------ daily streak */
  P.daily = function () {
    return (this.data.daily = this.data.daily || { last: "", streak: 0, best: 0, days: 0 });
  };
  // The streak as it stands today: it is broken once a whole day has passed without the daily set.
  P.streak = function (today = IG.dayKey()) {
    const d = this.daily();
    return d.last && dayNum(today) - dayNum(d.last) <= 1 ? d.streak : 0;
  };
  P.dailyDone = function (today = IG.dayKey()) {
    return this.daily().last === today;
  };
  P.recordDaily = function (today = IG.dayKey()) {
    const d = this.daily();
    if (d.last === today) return { streak: d.streak, first: false };
    d.streak = dayNum(today) - dayNum(d.last) === 1 ? d.streak + 1 : 1;
    d.best = Math.max(d.best || 0, d.streak);
    d.days = (d.days || 0) + 1;
    d.last = today;
    return { streak: d.streak, first: true };
  };

  /* ------------------------------------------------------------ achievements of the study loop */
  Object.assign(IG.badges, {
    daily: { name: IG.t("朝練"), icon: "☀", desc: IG.t("今日の 5 問を初めて解く") },
    streak7: { name: IG.t("一週間皆勤"), icon: "🔥", desc: IG.t("今日の 5 問を 7 日続けて解く") },
    streak30: { name: IG.t("習慣の人"), icon: "🗓", desc: IG.t("今日の 5 問を 30 日続けて解く") },
    learnt: { name: IG.t("苦手克服"), icon: "🧠", desc: IG.t("復習で 10 問を覚えきる（5 回続けて正解）") },
    timed: { name: IG.t("本番に強い"), icon: "⏱", desc: IG.t("時間制限ありの本番モードで模擬試験に合格") },
    roadmap: { name: IG.t("ロードマップ完走"), icon: "🗺", desc: IG.t("資格別ロードマップの全ステップを終える") },
    rewind: { name: IG.t("やり直し上手"), icon: "↶", desc: IG.t("巻き戻しを使ってミッションをクリア") },
  });
  P.give = function (id) {
    if (this.data.badges.includes(id) || !IG.badges[id]) return false;
    this.data.badges.push(id);
    return true;
  };
  // After a daily set / review / timed exam: the badges they earn (saved by the caller's save()).
  P.studyBadges = function () {
    const got = [];
    const d = this.daily();
    if (d.days >= 1 && this.give("daily")) got.push("daily");
    if (d.best >= 7 && this.give("streak7")) got.push("streak7");
    if (d.best >= 30 && this.give("streak30")) got.push("streak30");
    if ((this.data.learnt || 0) >= 10 && this.give("learnt")) got.push("learnt");
    for (const r of IG.roadmaps)
      if (IG.roadmap(r, this).done && this.give("roadmap")) {
        got.push("roadmap");
        break;
      }
    return got;
  };

  IG.studyBadges = (progress) => progress.studyBadges();

  /* ------------------------------------------------------------ roadmaps */
  // The three most asked-for exams get a hand-picked order of missions; any cert can be shown as one.
  IG.roadmaps = ["cka", "rhcsa", "saa-c03"];
  const MISSIONS = {
    "cka": ["k8s-01", "k8s-02", "k8s-03", "k8s-04", "k8s-05", "k8s-06", "k8s-07"],
    "rhcsa": ["basics-01", "basics-02", "basics-03", "basics-04", "basics-05", "basics-06", "basics-07", "basics-08"],
    "saa-c03": ["aws-01", "aws-02", "aws-03"],
  };
  IG.roadmapMissions = (certId, topic) =>
    (MISSIONS[certId] || IG.missionsOf(topic).map((m) => m.id)).filter((id) => IG.mission(id));
  /* Steps in study order: 1) levels 1-2, 2) levels 3-5, 3) the exam packs, 4) hands-on missions,
   * 5) the mock exam, 6) the mock exam with the clock on. Each item: { kind, ref|id, label, done }. */
  IG.roadmap = (certId, progress) => {
    const cert = IG.cert(certId);
    if (!cert) return null;
    const seen = new Set();
    const units = [];
    for (const d of cert.domains)
      for (const u of IG.domainUnits(d)) {
        const ref = IG.unitRef(u.topic, u.unit);
        if (!seen.has(ref)) seen.add(ref) && units.push(Object.assign({ ref }, u));
      }
    // the levels below the lowest one the exam names come first (Lv1 before Lv2), then all in level order
    for (const topic of new Set(units.filter((u) => u.unit.n).map((u) => u.topic))) {
      const low = Math.min(...units.filter((u) => u.topic === topic && u.unit.n).map((u) => Number(u.unit.n)));
      for (let n = 1; n < low; n++) {
        const unit = IG.drillLevel(topic, n);
        if (unit) units.push({ ref: IG.unitRef(topic, unit), topic, unit });
      }
    }
    units.sort((a, b) => (Number(a.unit.n) || 99) - (Number(b.unit.n) || 99));
    const unitItem = (u) => ({
      kind: "unit",
      ref: u.ref,
      topic: u.topic,
      unit: u.unit,
      label: IG.unitName(u.unit),
      done: progress.unitPassed(u.topic, u.unit),
    });
    const lv = (u) => Number(u.unit.n) || 99;
    const steps = [
      { title: IG.t("基礎を固める"), items: units.filter((u) => lv(u) <= 2).map(unitItem) },
      { title: IG.t("実務レベルへ"), items: units.filter((u) => lv(u) >= 3 && lv(u) <= 5).map(unitItem) },
      { title: IG.t("試験範囲の補講"), items: units.filter((u) => !u.unit.n).map(unitItem) },
      {
        title: IG.t("実機さながらの演習"),
        items: IG.roadmapMissions(certId, cert.topic).map((id) => ({
          kind: "mission",
          id,
          label: IG.mission(id).title,
          done: progress.cleared(id),
        })),
      },
      {
        title: IG.t("模擬試験"),
        items: [
          { kind: "exam", id: cert.id, label: IG.t("模擬試験に合格"), done: progress.examPassed(cert.id) },
          {
            kind: "timed",
            id: cert.id,
            label: IG.t("本番モード（時間制限あり）で合格"),
            done: !!(progress.exam(cert.id) || {}).timed,
          },
        ],
      },
    ].filter((s) => s.items.length);
    const all = steps.flatMap((s) => s.items);
    const doneN = all.filter((i) => i.done).length;
    return {
      cert,
      steps,
      done: all.length > 0 && doneN === all.length,
      pct: all.length ? Math.round((doneN / all.length) * 100) : 0,
      next: all.find((i) => !i.done) || null,
      count: { done: doneN, all: all.length },
    };
  };

  /* ------------------------------------------------------------ timed mock exam */
  IG.EXAM_SECONDS_PER_Q = 90; // about what CKA/RHCSA/SAA give per task or question
  IG.timedExamRun = (certId, size, rnd = Math.random) => {
    const run = IG.examRun(certId, size, rnd);
    run.meta.timed = true;
    run.meta.limit = run.items.length * IG.EXAM_SECONDS_PER_Q;
    run.meta.title = IG.t("{0}（本番モード）", { 0: run.meta.title });
    return run;
  };
  // Questions a timed exam ran out of time on count as wrong
  IG.Run.prototype.timeUp = function () {
    while (this.answers.length < this.items.length) {
      this.pos = this.answers.length;
      const it = this.items[this.pos];
      this.answers.push({
        item: it,
        given: null,
        correct: false,
        expected: it.q.c ? it.q.c[0] : it.q.a,
        rightPos: it.q.c ? it.order.indexOf(0) : -1,
        ref: IG.drillRef(it.topic, it.q.r),
        timeout: true,
      });
    }
    this.pos = this.items.length;
  };
  // Right answers per exam domain, for the result screen
  IG.Run.prototype.byDomain = function () {
    const out = new Map();
    for (const a of this.answers) {
      const k = a.item.domain || "";
      const r = out.get(k) || { name: k, right: 0, all: 0 };
      r.all++;
      if (a.correct) r.right++;
      out.set(k, r);
    }
    return [...out.values()];
  };

  /* ------------------------------------------------------------ play history (export) */
  P.addHistory = function (session) {
    const r = session.result || {};
    const h = (this.data.history = this.data.history || []);
    h.unshift({
      id: session.m.id,
      at: IG.clock.now(),
      stars: r.stars || 0,
      time: r.time || 0,
      hints: r.hints || 0,
      rewinds: session.rewinds || 0,
      gaveUp: !!session.gaveUp,
      lines: session.lines.slice(-300),
    });
    h.length = Math.min(h.length, IG.Progress.HISTORY_MAX);
  };
  const stamp = (t) => new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  // One play as a shell script: the commands in order, with the mission as comments
  IG.historyScript = (h) => {
    const m = IG.mission(h.id);
    return [
      "#!/usr/bin/env bash",
      `# CoreLab ${h.id}: ${m ? m.title : ""}`,
      `# ${stamp(h.at)} · ★${h.stars} · ${Math.floor(h.time / 60)}:${String(h.time % 60).padStart(2, "0")}`,
      IG.t("# ブラウザ内のシミュレーションで打ったコマンドです。実機で実行する前に内容を確かめてください。"),
      "",
      ...h.lines,
      "",
    ].join("\n");
  };
  // Every play kept, newest first, as Markdown (a study log)
  IG.historyMarkdown = (progress) => {
    const list = progress.data.history || [];
    const out = [`# ${IG.t("CoreLab コマンド履歴")}`, "", IG.t("{n} 回分（新しい順）", { n: list.length }), ""];
    for (const h of list) {
      const m = IG.mission(h.id);
      out.push(`## ${m ? m.title : h.id} (${h.id})`, "");
      out.push(
        `- ${stamp(h.at)}`,
        `- ★${h.stars}${h.gaveUp ? ` (${IG.t("解答参照")})` : ""} · ${IG.t("タイム")} ${Math.floor(h.time / 60)}:${String(h.time % 60).padStart(2, "0")} · ${IG.t("ヒント")} ${h.hints}${h.rewinds ? ` · ${IG.t("巻き戻し")} ${h.rewinds}` : ""}`,
        "",
        "```bash",
        ...h.lines,
        "```",
        "",
      );
    }
    return out.join("\n");
  };

  /* ------------------------------------------------------------ full-text search */
  const fold = (s) =>
    String(s || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const words = (q) =>
    fold(q)
      .split(/[\s　、,]+/)
      .filter(Boolean);
  // a hit needs every word; title hits rank above body hits
  function score(ws, title, body) {
    const t = fold(title),
      b = fold(body);
    let s = 0;
    for (const w of ws) {
      if (t.includes(w)) s += t === w ? 12 : t.startsWith(w) ? 8 : 5;
      else if (b.includes(w)) s += 1;
      else return 0;
    }
    return s;
  }
  function snippet(text, ws) {
    const flat = String(text || "").replace(/\s+/g, " ");
    const f = fold(flat);
    let at = -1;
    for (const w of ws) if ((at = f.indexOf(w)) >= 0) break;
    if (at < 0) return flat.slice(0, 90);
    const from = Math.max(0, at - 30);
    return (from ? "…" : "") + flat.slice(from, from + 100) + (from + 100 < flat.length ? "…" : "");
  }
  IG.SEARCH_MAX = 30;
  IG.searchAll = (q) => {
    const ws = words(q);
    const out = { missions: [], units: [], questions: [], certs: [], commands: [] };
    if (!ws.length) return out;
    const cut = (list) => list.sort((a, b) => b.score - a.score).slice(0, IG.SEARCH_MAX);
    for (const m of IG.missions) {
      if (m.sandbox) continue;
      const body = [m.summary, ...(m.story || []), ...m.objectives.flatMap((o) => [o.title, o.detail])].join(" ");
      const s = score(ws, m.title, body);
      if (s) out.missions.push({ score: s, id: m.id, title: m.title, text: snippet(m.summary + " " + body, ws) });
    }
    for (const topic of IG.drillTopics())
      for (const unit of IG.drillUnits(topic)) {
        const ref = IG.unitRef(topic, unit);
        const s = score(ws, unit.title, [unit.goal, ...unit.points].join(" "));
        if (s) out.units.push({ score: s, ref, topic, title: IG.unitName(unit), text: snippet(unit.goal, ws) });
        unit.qs.forEach((qq, i) => {
          const body = [qq.code, ...(qq.c || []), qq.a, qq.x].join(" ");
          const s2 = score(ws, qq.q, body);
          if (s2) out.questions.push({ score: s2, id: `${ref}:${i}`, topic, title: qq.q, text: snippet(qq.x, ws) });
        });
      }
    for (const c of IG.certs) {
      const s = score(ws, `${c.code} ${c.name}`, [c.org, c.note, ...c.domains.map((d) => d.name)].join(" "));
      if (s) out.certs.push({ score: s, id: c.id, topic: c.topic, title: `${c.code} ${c.name}`, text: c.org });
    }
    if (IG.cmdref && IG.cmdref.search) {
      out.commands = IG.cmdref.search(q, { limit: 12 }).map((h) => ({ kind: h.kind, item: h.item }));
    }
    out.missions = cut(out.missions);
    out.units = cut(out.units);
    out.questions = cut(out.questions);
    out.certs = cut(out.certs);
    return out;
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
