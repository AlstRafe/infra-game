#!/usr/bin/env node
/* Checks the learning data and engine: every question has choices or a model answer that passes its
 * own check, an explanation and a resolvable source; every certification's domains add up to 100%
 * and point at drills that exist; drills and mock exams can be played to a scored result.
 * Usage: node tests/run-learn.js [-v]  */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith("js/ui/"));

const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, TextDecoder, setTimeout, clearTimeout });
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
const IG = ctx.IG;

const verbose = process.argv.includes("-v");
let failed = 0;
const fail = (msg) => {
  failed++;
  console.log("FAIL  " + msg);
};

/* ---------------------------------------------------------------- drills */
let units = 0,
  questions = 0;
for (const topic of IG.drillTopics()) {
  const d = IG.drills[topic];
  if (d.levels.length !== IG.levels.length) fail(`${topic}: ${d.levels.length} levels (expected ${IG.levels.length})`);
  d.levels.forEach((l, i) => {
    if (l.n !== i + 1) fail(`${topic}: level ${i + 1} has n=${l.n}`);
  });
  for (const unit of IG.drillUnits(topic)) {
    units++;
    const where = `${topic}:${unit.n || "#" + unit.id} ${unit.title}`;
    if (!unit.title || !unit.goal) fail(`${where}: title/goal missing`);
    if (!(unit.points || []).length) fail(`${where}: no points`);
    if (!(unit.refs || []).length) fail(`${where}: no sources`);
    for (const k of unit.refs || []) if (!IG.drillRef(topic, k)) fail(`${where}: unknown source key "${k}"`);
    if (unit.qs.length < 3) fail(`${where}: only ${unit.qs.length} questions`);
    for (const q of unit.qs) {
      questions++;
      const qw = `${where} / "${String(q.q).slice(0, 28)}…"`;
      if (!q.x) fail(`${qw}: no explanation`);
      const ref = IG.drillRef(topic, q.r);
      if (!ref) fail(`${qw}: unknown source key "${q.r}"`);
      else if (!/^https:\/\//.test(ref.url)) fail(`${qw}: source is not https`);
      if (q.c) {
        if (q.c.length < 3) fail(`${qw}: ${q.c.length} choices`);
        if (new Set(q.c).size !== q.c.length) fail(`${qw}: duplicate choices`);
      } else if (q.a) {
        if (!(q.ok || []).length) fail(`${qw}: typed question without accepted patterns`);
        if (!IG.checkTyped(q, q.a)) fail(`${qw}: the model answer "${q.a}" fails its own check`);
        if (IG.checkTyped(q, "definitely not the answer")) fail(`${qw}: accepts arbitrary text`);
      } else fail(`${qw}: neither choices nor a model answer`);
    }
  }
  // the missions a level cites must exist
  for (const l of d.levels)
    for (const id of l.missions || []) if (!IG.mission(id)) fail(`${topic}:${l.n} cites unknown mission "${id}"`);
}
console.log(`PASS  drills      ${IG.drillTopics().length} topics · ${units} question sets · ${questions} questions`);

/* ---------------------------------------------------------------- certifications */
for (const c of IG.certs) {
  const w = c.domains.reduce((n, d) => n + d.weight, 0);
  if (Math.abs(w - 100) > 0.5) fail(`${c.code}: domain weights add up to ${w}%`);
  if (!/^https:\/\//.test(c.url)) fail(`${c.code}: exam guide URL is not https`);
  if (!c.code || !c.name || !c.org || !IG.certLevels[c.level]) fail(`${c.code || c.id}: incomplete metadata`);
  for (const d of c.domains) {
    if (d.out && (d.units || []).length) fail(`${c.code} / ${d.name}: marked out of scope but maps to drills`);
    for (const ref of d.units || []) if (!IG.drillUnit(ref).unit) fail(`${c.code} / ${d.name}: unknown drill "${ref}"`);
  }
  const cov = IG.certCoverage(c);
  if (verbose)
    console.log(
      `      ${c.code.padEnd(20)} ${String(cov.pct + "%").padStart(5)} covered · ${String(cov.out + "%").padStart(4)} out of scope · pool ${cov.qs}`,
    );
}
const dup = IG.certs.map((c) => c.id).filter((id, i, a) => a.indexOf(id) !== i);
if (dup.length) fail(`duplicate certification ids: ${dup}`);
console.log(
  `PASS  certs       ${IG.certs.length} exams · ${IG.drillTopics().filter((t) => IG.certsOf(t).length).length} topics mapped`,
);

/* ---------------------------------------------------------------- playing a drill */
function play(run, right) {
  while (!run.done) {
    const it = run.current;
    run.answer(
      it.q.c ? (right ? it.order.indexOf(0) : (it.order.indexOf(0) + 1) % it.order.length) : right ? it.q.a : "nope",
    );
    run.next();
  }
  return run.result();
}
for (const topic of IG.drillTopics()) {
  for (const unit of IG.drillUnits(topic)) {
    const ref = unit.n ? unit.n : "#" + unit.id;
    const res = play(IG.drillRun(topic, ref), true);
    if (res.score !== res.total || !res.passed) fail(`${topic}:${ref}: a perfect run scored ${res.score}/${res.total}`);
    const bad = play(IG.drillRun(topic, ref), false);
    if (bad.score !== 0 || bad.passed) fail(`${topic}:${ref}: a wrong run scored ${bad.score}/${bad.total}`);
  }
}
console.log("PASS  drill runs  perfect runs pass, wrong runs fail, in every question set");

/* ---------------------------------------------------------------- mock exams */
let small = 0;
for (const c of IG.certs) {
  const cov = IG.certCoverage(c);
  const size = Math.min(IG.EXAM_SIZE, cov.qs);
  const run = IG.examRun(c.id, size);
  if (!run.items.length) {
    fail(`${c.code}: mock exam has no questions`);
    continue;
  }
  if (run.items.length < size) fail(`${c.code}: asked for ${size} questions, got ${run.items.length}`);
  if (new Set(run.items.map((i) => i.q)).size !== run.items.length) fail(`${c.code}: the same question appears twice`);
  if (run.items.length < 5) small++;
  const res = play(run, true);
  if (res.score !== res.total || !res.passed) fail(`${c.code}: a perfect mock exam scored ${res.score}/${res.total}`);
}
console.log(
  `PASS  mock exams  ${IG.certs.length} exams playable${small ? ` (${small} with fewer than 5 questions)` : ""}`,
);

/* ---------------------------------------------------------------- progress */
const store = (() => {
  const m = {};
  return {
    getItem: (k) => (k in m ? m[k] : null),
    setItem: (k, v) => {
      m[k] = String(v);
    },
  };
})();
const p = new IG.Progress(store);
const r1 = IG.drillRun("basics", 1);
const rec = p.recordRun(r1, play(r1, true));
if (!p.drillPassed("basics", 1)) fail("progress: a passed drill is not recorded");
if (rec.gain !== IG.drillXp(1)) fail(`progress: XP for Lv1 was ${rec.gain}`);
if (!p.data.badges.includes("study")) fail("progress: the 予習派 badge was not given");
const again = IG.drillRun("basics", 1);
if (p.recordRun(again, play(again, true)).gain !== 0) fail("progress: XP given twice for the same drill");
const ex = IG.examRun("cka");
const erec = p.recordRun(ex, play(ex, true));
if (!p.examPassed("cka") || erec.gain !== IG.examXp) fail("progress: a passed mock exam is not recorded");
if (!p.data.badges.includes("exam")) fail("progress: the 試験合格 badge was not given");
const restored = new IG.Progress(store);
if (!restored.drillPassed("basics", 1) || !restored.examPassed("cka")) fail("progress: not restored from storage");
console.log("PASS  progress    drill/exam results, XP once per unit, badges, persistence");

/* ---------------------------------------------------------------- review of missed questions */
const half = IG.drillRun("k8s", 2);
for (let i = 0; !half.done; i++) {
  const it = half.current;
  half.answer(i % 2 ? (it.q.c ? it.order.indexOf(0) : it.q.a) : it.q.c ? it.order.indexOf(1) : "no");
  half.next();
}
const missed = half.result().missed.length;
const review = IG.reviewRun(half);
const before = JSON.stringify(p.data);
if (!review || review.items.length !== missed)
  fail(`review: ${missed} missed, review asks ${review && review.items.length}`);
else {
  const rres = play(review, true);
  const rrec = p.recordRun(review, rres);
  if (!rres.passed || rrec.gain || JSON.stringify(p.data) !== before) fail("review: it changed the progress");
  if (IG.reviewRun(review)) fail("review: a review with nothing missed offers another");
  const twice = IG.reviewRun(half);
  if (twice.meta.from !== half.meta || !twice.meta.title.includes(half.meta.title)) fail("review: lost its drill");
}
if (IG.reviewRun(r1)) fail("review: a perfect run offers a review");
console.log(`PASS  review      ${missed} missed questions asked again, nothing recorded`);

const mem = () => {
  const m = {};
  return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => (m[k] = String(v)) };
};
/* ---------------------------------------------------------------- backup (export / import) */
{
  const home = new IG.Progress(mem());
  home.record(IG.mission("basics-01"), { stars: 3, time: 100, hints: 0, xp: 150, fast: true });
  const hr = IG.drillRun("docker", 1);
  home.recordRun(hr, play(hr, true));
  const file = home.export();
  const away = new IG.Progress(mem());
  away.record(IG.mission("basics-01"), { stars: 1, time: 50, hints: 3, xp: 75, fast: false });
  away.record(IG.mission("docker-01"), { stars: 2, time: 200, hints: 1, xp: 90, fast: false });
  const r = away.import(file);
  const b1 = away.data.missions["basics-01"];
  if (r.error || b1.stars !== 3 || b1.best !== 50 || b1.xp !== 150 || !away.cleared("docker-01"))
    fail(`backup: merged mission results are wrong ${JSON.stringify(b1)}`);
  if (!away.drillPassed("docker", 1) || !away.data.badges.includes("study")) fail("backup: drills/badges not merged");
  const want = 150 + 90 + IG.drillXp(1);
  if (away.data.xp !== want || r.xp !== want) fail(`backup: XP ${away.data.xp}, expected ${want}`);
  if (JSON.stringify(away.import(file)) !== JSON.stringify(r)) fail("backup: reading the same file twice changed it");
  for (const bad of [
    "",
    "{",
    "[]",
    '{"app":"other","progress":{"xp":1,"missions":{},"badges":[]}}',
    '{"app":"corelab","progress":{"xp":"9","missions":{}}}',
    '{"app":"corelab","progress":{"xp":1,"missions":[],"badges":[]}}',
  ])
    if (!away.import(bad).error) fail(`backup: accepted ${bad || "an empty file"}`);
  away.import('{"app":"corelab","progress":{"xp":0,"missions":{"__proto__":{"stars":3}},"badges":["no-such-badge"]}}');
  if ({}.stars || away.data.badges.includes("no-such-badge"))
    fail("backup: a crafted file changed objects or added a badge");
  if (new IG.Progress(away.storage).data.xp !== want) fail("backup: the merge was not saved");
}
console.log("PASS  backup      export, merge on import (best results, XP again, badges), bad files refused");

/* ---------------------------------------------------------------- study loop (js/game/study.js) */
{
  const all = IG.allQuestions();
  if (all.length !== questions) fail(`study: ${all.length} question ids for ${questions} questions`);
  if (new Set(all.map((x) => x.id)).size !== all.length) fail("study: question ids repeat");
  for (const x of all)
    if (IG.qid(x.q) !== x.id || IG.question(x.id).q !== x.q) fail(`study: id ${x.id} not round-trip`);
  // spaced repetition: wrong → box 1 due tomorrow; right moves up; right in box 5 = learnt
  const p = new IG.Progress(mem());
  const q = all[0].q;
  p.srsAnswer(q, false, "2026-12-01");
  if (p.srsDue("2026-12-01").length || p.srsDue("2026-12-02")[0] !== all[0].id)
    fail("study: wrong answer not due next day");
  let day = IG.dayNum("2026-12-02");
  const key = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
  for (let i = 0; i < 4; i++) {
    const r = p.srsAnswer(q, true, key(day));
    if (!r || r.box !== i + 2 || r.due !== day + IG.SRS_DAYS[i + 1])
      fail(`study: box after ${i + 1} right answers ${JSON.stringify(r)}`);
    day = r.due;
  }
  if (p.srsAnswer(q, true, key(day)) !== "learnt" || p.srsCount() || p.data.learnt !== 1)
    fail("study: 5 right answers did not learn the question");
  if (p.srsAnswer(all[1].q, true, "2026-12-01")) fail("study: a right answer of a new question entered the review");
  // review run + practice runs record nothing as drills
  p.srsAnswer(all[2].q, false, "2026-12-01");
  const rr = IG.srsRun(p, Math.random, "2026-12-05");
  if (!rr || rr.items.length !== 1) fail("study: review run");
  else if (p.recordRun(rr, rr.result()).gain || Object.keys(p.drills()).length) fail("study: review run recorded");
  if (IG.srsRun(p, Math.random, "2026-12-01")) fail("study: review run before the due day");
  // daily set: 5 different questions, the same all day, another set the next day
  const d1 = IG.dailyIds("2026-12-17");
  if (d1.length !== IG.DAILY_SIZE || new Set(d1).size !== d1.length || !d1.every((id) => IG.question(id)))
    fail(`study: daily set ${d1}`);
  if (JSON.stringify(IG.dailyIds("2026-12-17")) !== JSON.stringify(d1)) fail("study: daily set changes within a day");
  if (JSON.stringify(IG.dailyIds("2026-12-18")) === JSON.stringify(d1)) fail("study: daily set repeats the next day");
  // streak: consecutive days count up, a missed day starts again, the same day counts once
  const s = new IG.Progress(mem());
  for (const k of ["2026-12-01", "2026-12-02", "2026-12-02", "2026-12-03"]) s.recordDaily(k);
  if (s.streak("2026-12-03") !== 3 || s.streak("2026-12-04") !== 3 || s.streak("2026-12-05") !== 0)
    fail(`study: streak ${JSON.stringify(s.daily())}`);
  s.recordDaily("2026-12-06");
  const dd = s.daily();
  if (dd.streak !== 1 || dd.best !== 3 || dd.days !== 4) fail(`study: streak after a gap ${JSON.stringify(dd)}`);
  if (!s.studyBadges().includes("daily")) fail("study: daily badge");
  for (let i = 7; i < 14; i++) s.recordDaily(`2026-12-${String(i).padStart(2, "0")}`);
  if (!s.studyBadges().includes("streak7")) fail("study: 7-day badge");
  // stored data survives a reload; broken data is dropped
  s.save();
  const back = new IG.Progress(s.storage);
  if (back.daily().best !== s.daily().best) fail("study: daily not kept");
  const bad = IG.Progress.clean({
    srs: { a: { box: 9, due: 1 }, b: { box: 1, due: "x" }, c: { box: 2, due: 5 } },
    daily: { last: "x", streak: -1 },
  });
  if (Object.keys(bad.srs).join() !== "c" || bad.daily.last !== "" || bad.daily.streak !== 0)
    fail(`study: clean ${JSON.stringify(bad)}`);
  // import keeps the longer streak and the review queue
  const other = new IG.Progress(mem());
  other.srsAnswer(all[3].q, false, "2026-12-01");
  other.recordDaily("2026-12-01");
  const merged = new IG.Progress(mem());
  merged.import(s.export());
  merged.import(other.export());
  if (merged.daily().best !== s.daily().best || !merged.srs()[all[3].id])
    fail("study: import did not merge the study loop");
  // a reset leaves its time, so an account does not bring the old record back from another device
  merged.reset();
  const cleared = new IG.Progress(merged.storage);
  if (!(cleared.data.reset > 0) || cleared.daily().best || Object.keys(cleared.srs()).length)
    fail(`study: reset ${JSON.stringify(cleared.data)}`);
  // roadmaps: every featured one exists, starts at 0% and its steps link to real things
  for (const id of IG.roadmaps) {
    const r = IG.roadmap(id, new IG.Progress(mem()));
    if (!r || r.pct !== 0 || r.steps.length < 4 || !r.next) fail(`study: roadmap ${id}`);
    for (const st of r ? r.steps : [])
      for (const it of st.items)
        if (
          it.kind === "mission" ? !IG.mission(it.id) : it.kind === "unit" ? !IG.drillUnit(it.ref).unit : !IG.cert(it.id)
        )
          fail(`study: roadmap ${id} links to a missing ${it.kind} ${it.ref || it.id}`);
  }
  for (const c of IG.certs) if (!IG.roadmap(c.id, new IG.Progress(mem()))) fail(`study: no roadmap for ${c.id}`);
  // timed mock exam: time up marks the rest wrong; the timed pass is remembered
  const te = IG.timedExamRun("cka", 10);
  if (!te.meta.timed || te.meta.limit !== te.items.length * IG.EXAM_SECONDS_PER_Q) fail("study: timed exam meta");
  te.answer(0);
  te.next();
  te.timeUp();
  if (!te.done || te.answers.length !== te.items.length || te.answers.slice(1).some((a) => a.correct))
    fail("study: time up");
  const tp = new IG.Progress(mem());
  const te2 = IG.timedExamRun("cka", 10);
  tp.recordRun(te2, { score: 10, total: 10, pct: 1, passed: true, missed: [], time: 1 });
  if (!tp.exam("cka").timed || !tp.data.badges.includes("timed")) fail("study: timed pass not kept");
  if (te.byDomain().reduce((n, d) => n + d.all, 0) !== te.items.length) fail("study: by domain");
  // full-text search finds each kind
  const hits = IG.searchAll("SELinux");
  if (!hits.units.length && !hits.questions.length) fail("study: search SELinux found no questions");
  const m = IG.searchAll(IG.mission("k8s-03").title);
  if (!m.missions.some((x) => x.id === "k8s-03")) fail("study: search by mission title");
  if (!IG.searchAll("CKA").certs.some((c) => c.id === "cka")) fail("study: search by cert code");
  if (IG.searchAll("").missions.length) fail("study: empty search");
}
console.log("PASS  study       question ids, spaced repetition, daily set + streak, roadmaps, timed exam, search");

/* ---------------------------------------------------------------- missions ↔ drills */
const linked = IG.missions.filter((m) => !m.sandbox && IG.drillsForMission(m.id).length);
if (linked.length < IG.missions.filter((m) => !m.sandbox).length / 2)
  fail(`only ${linked.length} missions link to a drill`);
console.log(
  `PASS  links       ${linked.length}/${IG.missions.filter((m) => !m.sandbox).length} missions link to a drill`,
);

console.log(failed ? `\n${failed} problem(s)` : "\nすべて OK");
process.exit(failed ? 1 : 0);
