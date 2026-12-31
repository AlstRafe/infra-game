/* CoreLab UI controller: routing, home map, learning (drills & mock exams), mission screen,
 * terminal, editor, modals. */
(function (IG) {
  "use strict";
  const U = IG.util;
  /** @type {(id: string) => any} element by id (what the screen needs of it is not typed yet) */
  const $ = (id) => document.getElementById(id);
  const esc = U.escapeHtml;
  const T = IG.t;

  let storage;
  try {
    storage = window.localStorage;
    storage.getItem("probe");
  } catch (e) {
    storage = null;
  }
  const progress = new IG.Progress(storage);
  // missions written in the mission editor (#/make) and the sync code (js/game/custom.js, cloud.js)
  const customStore = (IG.customStore = new IG.custom.Store(storage));
  const sync = new IG.cloud.Sync(storage, progress, customStore);
  let makeUI = null;
  let missionView = null,
    session = null,
    tick = null,
    toastTimer = null;
  let run = null; // the drill / mock exam being played
  let stash = null; // a mission left for a drill, so it can resume where it was
  const term = { history: [], idx: 0, lastTab: "", pending: null, search: null, clock: 0 };
  const editor = {
    path: null,
    host: null,
    original: "",
    file: "",
    readonly: false,
    req: null,
    kind: "vi",
    vim: null,
    prompt: null,
    cut: "",
    cutAt: -1,
  };

  // One column: phones, held sideways too (the same condition in css/app.css). A field takes the focus there only when it
  // is touched: the focus opens a keyboard over half of the screen.
  const ONE_COLUMN = window.matchMedia("(max-width: 820px), (max-height: 500px)");
  // One of the sites of a list (js/core/first.js): the way back to it, its release notes and its skills check
  const IN_LIST = document.documentElement.classList.contains("in-list");

  /* ------------------------------------------------------------ helpers */
  function toast(msg, good) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.toggle("good", !!good);
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2800);
  }
  /** Another screen in place of this one, which shows nothing itself: the browser's Back must not come here again (it
   * would be sent on once more, and nobody could get past it). */
  const instead = (hash) => location.replace(hash);
  /** A link to a mission, question or unit that is not here (made in another browser, or cut off): the list it belongs
   * to, saying so. */
  function lost(list) {
    instead(list);
    toast(T("この項目は見つかりませんでした。"));
  }
  const trackOf = (id) => IG.tracks.find((t) => t.id === id);
  const fmtTime = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const starText = (n, total = 3) => "<span>★</span>".repeat(n) + '<span class="empty">★</span>'.repeat(total - n);
  // `cmd` in a text → clickable code: in a mission it types into the terminal, elsewhere (ref) it opens the command dictionary
  function inlineCode(text, ref) {
    return esc(text).replace(/`([^`]+)`/g, (_, c) =>
      ref
        ? `<code data-ref-cmd="${c.replace(/"/g, "&quot;")}" title="${T("クリックでコマンド辞典を開く")}">${c}</code>`
        : `<code data-cmd="${c.replace(/"/g, "&quot;")}" title="${T("クリックでターミナルに入力")}">${c}</code>`,
    );
  }
  const VIEWS = [
    "viewHome",
    "viewLearn",
    "viewDrill",
    "viewMission",
    "viewRef",
    "viewChanges",
    "viewSurvey",
    "viewMake",
    "viewShift",
  ];
  function showView(id) {
    for (const v of VIEWS) $(v).hidden = v !== id;
    delete document.documentElement.dataset.opening; // from here on the screen is ours (js/core/first.js)
  }
  function nextMission() {
    for (const t of IG.tracks) for (const m of IG.missionsOf(t.id)) if (!progress.cleared(m.id)) return m;
    return null;
  }
  function setNav(which) {
    document.querySelectorAll("[data-nav]").forEach((/** @type {HTMLElement} */ a) => {
      a.classList.toggle("active", a.dataset.nav === which);
      if (a.dataset.nav === which) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }

  /* ------------------------------------------------------------ profile */
  function renderProfile() {
    const r = progress.rank();
    const { put } = IG.wrap;
    put($("rankBadge"), `<span>Lv${r.idx + 1}</span>`);
    $("rankBadge").style.setProperty("--pct", r.pct + "%");
    put($("rankName"), esc(r.cur.name));
    $("xpFill").style.width = r.pct + "%";
    put($("xpText"), r.next ? `${progress.data.xp} / ${r.next.xp} XP` : `${progress.data.xp} XP · MAX`);
    $("profileChip").title = r.next
      ? T("次のランク「{rank}」まで {xp} XP", { rank: r.next.name, xp: r.next.xp - progress.data.xp })
      : T("最高ランク到達");
  }

  /* ------------------------------------------------------------ home (js/ui/home.js), the shift and the report (duty.js) */
  let homeUI = null;
  let firstLine = null; // typed on the home's desk: runs as soon as its mission is open
  const reports = new IG.report.Reports(storage);
  /** Opens a mission afresh, from wherever the page is. */
  function start(id) {
    $("resultModal").hidden = true;
    stash = null;
    if (location.hash === `#/play/${id}`) openMission(id, true);
    else location.hash = `#/play/${id}`;
  }
  const shared = {
    progress,
    reports,
    toast,
    fmtTime,
    starText,
    inlineCode,
    trackOf,
    nextMission,
    download,
    start,
    begin(id, line) {
      firstLine = line ? { id, line } : null;
      start(id);
    },
  };
  function showHome() {
    stopMission();
    run = null;
    showView("viewHome");
    document.title = `CoreLab | ${T("インフラ運用トレーニングゲーム")}`;
    setNav("home");
    renderProfile();
    homeUI = homeUI || new IG.Home(shared);
    homeUI.show();
  }
  const duty = new IG.Duty(shared);
  const reportForm = new IG.ReportForm(shared);
  function showShift() {
    stopMission();
    run = null;
    showView("viewShift");
    setNav("shift");
    renderProfile();
    window.scrollTo(0, 0);
    document.title = `${T("当番に入る")} | CoreLab`;
    duty.render();
  }

  /* ------------------------------------------------------------ learning: drills & certifications */
  // A unit is "<topic>:<n>" or "<topic>:#<id>"; in a URL the pack id is written "e.<id>".
  const refToUrl = (ref) => String(ref).replace(/^#/, "e.");
  const urlToRef = (s) => (String(s).startsWith("e.") ? "#" + String(s).slice(2) : String(s));
  const pct = (x) => Math.round(x * 100) + "%";
  function refLinks(topic, keys) {
    const list = (keys || []).map((k) => IG.drillRef(topic, k)).filter(Boolean);
    if (!list.length) return "";
    return `<ul class="src-list">${list.map((r) => `<li><a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a></li>`).join("")}</ul>`;
  }
  function unitStat(topic, unit) {
    const d = progress.drill(topic, unit.n ? unit.n : "#" + unit.id);
    if (!d) return { label: T("未挑戦"), cls: "" };
    if (d.passed) return { label: T("合格 {pct}", { pct: pct(d.best) }), cls: "passed" };
    return { label: T("最高 {pct}", { pct: pct(d.best) }), cls: "tried" };
  }

  function showLearn(topic) {
    stashMission();
    stopMission();
    run = null;
    showView("viewLearn");
    setNav("learn");
    renderProfile();
    window.scrollTo(0, 0);
    if (topic && IG.drills[topic]) renderLearnTopic(topic);
    else renderLearnIndex();
  }
  function renderLearnIndex() {
    document.title = `${T("ラーニング")} | CoreLab`;
    $("learnTitle").textContent = T("分野ごとの学習問題");
    $("learnLead").textContent = T(
      "ミッションに必要な知識を、入門からエキスパートまで 5 段階で。問題はすべて公式ドキュメントが出典で、各分野の認定資格の試験範囲に対応しています。",
    );
    $("learnCrumb").hidden = true;
    const topics = IG.drillTopics();
    const allUnits = topics.reduce((n, t) => n + IG.drillUnits(t).length, 0);
    const passedUnits = topics.reduce(
      (n, t) => n + IG.drillUnits(t).filter((u) => progress.unitPassed(t, u)).length,
      0,
    );
    const exams = IG.certs.filter((c) => progress.examPassed(c.id)).length;
    $("learnBody").innerHTML = `
      ${studyStrip()}
      <h2 class="section-label big">${T("分野ごとの学習問題")}</h2>
      <dl class="hero-stats learn-stats">
        <div><dt>${T("合格した問題集")}</dt><dd>${passedUnits}/${allUnits}</dd></div>
        <div><dt>${T("模擬試験 合格")}</dt><dd>${exams}/${IG.certs.length}</dd></div>
        <div><dt>${T("収録問題")}</dt><dd>${topics.reduce((n, t) => n + IG.drillUnits(t).reduce((m, u) => m + u.qs.length, 0), 0)}</dd></div>
      </dl>
      <div class="learn-grid">${topics
        .map((t) => {
          const d = IG.drills[t],
            tr = trackOf(t);
          const done = progress.drillPassedCount(t),
            nx = progress.nextDrill(t);
          const certs = IG.certsOf(t);
          return `<article class="learn-card" style="--tc:${tr.color}">
          <header><span class="track-icon" data-t="${t}" aria-hidden="true"></span><div><h2>${esc(tr.name)}</h2><p>${esc(d.blurb)}</p></div></header>
          <ol class="level-dots" aria-label="${T("レベルの進捗")}">${d.levels
            .map((l) => {
              const s = unitStat(t, l);
              return `<li class="${s.cls}" title="Lv${l.n} ${esc(l.title)} — ${s.label}"><b>${l.n}</b><span>${esc(IG.levels[l.n - 1].name)}</span></li>`;
            })
            .join("")}</ol>
          <p class="learn-meta">${T("段階 {done}/{all} 合格", { done, all: d.levels.length })}${(d.extras || []).length ? ` · ${T("資格対策 {n} 本", { n: (d.extras || []).length })}` : ""}${certs.length ? ` · ${T("対応資格 {n}", { n: certs.length })}` : ""}</p>
          <footer><a class="btn primary small" href="#/drill/${t}/${nx.n}">${done ? T("続ける") : T("はじめる")}: Lv${nx.n} ${esc(nx.title)}</a><a class="btn ghost small" href="#/learn/${t}">${T("分野の詳細")} →</a></footer>
        </article>`;
        })
        .join("")}</div>
      <p class="small-print">${T("出典リンクは各認定機関・ベンダーの公式ドキュメントです（新しいタブで開きます）。内容は 2026 年 10 月時点の公開情報にもとづきます。")}</p>`;
  }
  function renderLearnTopic(topic) {
    const d = IG.drills[topic],
      tr = trackOf(topic);
    document.title = `${T("{track} のラーニング", { track: tr.name })} | CoreLab`;
    $("learnTitle").textContent = T("{track} — 学習問題", { track: tr.name });
    $("learnLead").textContent = d.blurb;
    const crumb = $("learnCrumb");
    crumb.hidden = false;
    crumb.innerHTML = `<a href="#/learn">← ${T("分野一覧")}</a>${d.certs ? `<span class="cert-hint">${T("対応資格")}: ${esc(d.certs)}</span>` : ""}`;
    const unitCard = (unit, extra) => {
      const ref = unit.n ? unit.n : "#" + unit.id;
      const s = unitStat(topic, unit);
      const certs = IG.certsForUnit(`${topic}:${ref}`);
      return `<article class="unit ${s.cls}">
        <header>
          <span class="unit-badge">${unit.n ? "Lv" + unit.n : T("資格")}</span>
          <div><h3>${esc(unit.title)}</h3><small>${esc(unit.goal)}</small></div>
          <span class="unit-stat">${esc(s.label)}</span>
        </header>
        <ul class="points">${unit.points.map((p) => `<li>${inlineCode(p, true)}</li>`).join("")}</ul>
        ${cmdChips(`${topic}:${ref}`)}
        ${refLinks(topic, unit.refs)}
        ${
          certs.length
            ? `<p class="unit-certs">${T("試験範囲")}: ${certs
                .slice(0, 6)
                .map((c) => `<a href="#/learn/${topic}#cert-${c.id}">${esc(c.code)}</a>`)
                .join(T("、"))}${certs.length > 6 ? ` ${T("ほか {n}", { n: certs.length - 6 })}` : ""}</p>`
            : ""
        }
        <footer><a class="btn ${extra ? "ghost" : "primary"} small" href="#/drill/${topic}/${refToUrl(ref)}">${s.cls ? T("もう一度解く") : T("問題を解く")}${T("（{n} 問）", { n: unit.qs.length })}</a>
        ${
          (unit.missions || []).length
            ? (unit.missions || [])
                .map((id) => {
                  const m = IG.mission(id);
                  return m
                    ? `<a class="btn ghost small" href="#/play/${id}">${T("関連ミッション")}: ${esc(m.title)}</a>`
                    : "";
                })
                .join("")
            : ""
        }</footer>
      </article>`;
    };
    const certs = IG.certsOf(topic);
    $("learnBody").innerHTML = `
      <h2 class="section-label big">${T("段階別（入門 → エキスパート）")}</h2>
      <div class="units">${d.levels.map((l) => unitCard(l, false)).join("")}</div>
      ${
        (d.extras || []).length
          ? `<h2 class="section-label big">${T("資格対策の補講")}</h2>
        <p class="muted flat">${T("段階別の 5 本に加えて、資格の試験範囲を埋めるための問題集です。")}</p>
        <div class="units">${d.extras.map((e) => unitCard(e, true)).join("")}</div>`
          : ""
      }
      ${
        certs.length
          ? `<h2 class="section-label big">${T("対応資格と試験範囲")}</h2>
        <p class="muted flat">${T("公式の出題範囲（ドメインと配点）に、このゲームのどの問題集が対応しているかを示します。模擬試験は配点に応じて出題します。")}${IG.certNotes[topic] ? esc(T(IG.certNotes[topic])) : ""}</p>
        <div class="certs">${certs.map((c) => certCard(c, topic)).join("")}</div>`
          : ""
      }`;
    if (location.hash.includes("#cert-")) {
      const el = /** @type {HTMLDetailsElement | null} */ (
        document.getElementById(location.hash.split("#cert-")[1] ? "cert-" + location.hash.split("#cert-")[1] : "")
      );
      if (el) {
        el.open = true;
        el.scrollIntoView({ block: "center" });
      }
    }
  }
  function certCard(c, topic) {
    const cov = IG.certCoverage(c);
    const ex = progress.exam(c.id);
    const size = Math.min(IG.EXAM_SIZE, cov.qs);
    return `<details class="cert" id="cert-${c.id}">
      <summary>
        <span class="cert-code">${esc(c.code)}</span>
        <span class="cert-name">${esc(c.name)}<small>${esc(c.org)} · ${esc(IG.certLevels[c.level] || "")}${ex ? (ex.passed ? ` · ${T("模擬試験 合格")}` : ` · ${T("模擬試験 最高 {pct}", { pct: pct(ex.best) })}`) : ""}</small></span>
        <span class="cov" title="${T("公式の配点のうち、このゲームの問題集が対応している割合")}"><i style="width:${cov.pct}%"></i><b>${cov.pct}%</b></span>
      </summary>
      <div class="cert-body">
        ${c.note ? `<p class="muted flat">${esc(c.note)}</p>` : ""}
        <p class="flat"><a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${T("公式の試験範囲を見る")}</a>${cov.out ? ` · ${T("このゲームの範囲外: 配点 {pct}%", { pct: cov.out })}` : ""}${cov.missing ? ` · ${T("未対応: 配点 {pct}%", { pct: cov.missing })}` : ""}</p>
        <table class="dom-table">
          <thead><tr><th>${T("出題範囲（公式）")}</th><th>${T("配点")}</th><th>${T("対応する問題集")}</th></tr></thead>
          <tbody>${c.domains
            .map((dm) => {
              const units = IG.domainUnits(dm);
              const cell = dm.out
                ? `<span class="out">${T("このゲームの範囲外")}</span>`
                : units.length
                  ? units
                      .map(
                        (u) =>
                          `<a href="#/drill/${u.topic}/${refToUrl(IG.unitRef(u.topic, u.unit).split(":")[1])}">${esc((u.topic === topic ? "" : (trackOf(u.topic) || {}).short + " ") + IG.unitName(u.unit))}</a>`,
                      )
                      .join("、")
                  : `<span class="out">${T("未対応")}</span>`;
              return `<tr class="${dm.out ? "is-out" : units.length ? "" : "is-missing"}"><td>${esc(dm.name)}</td><td>${dm.weight}%</td><td>${cell}</td></tr>`;
            })
            .join("")}</tbody>
        </table>
        ${size >= 5 ? `<p class="cert-actions"><a class="btn primary small" href="#/exam/${c.id}">${T("模擬試験に挑戦（{n} 問 · 合格 {pass}%）", { n: size, pass: Math.round(IG.EXAM_PASS * 100) })}</a><a class="btn ghost small" href="#/exam/${c.id}/timed">${T("本番モード（{min} 分・解説は最後）", { min: Math.round((size * IG.EXAM_SECONDS_PER_Q) / 60) })}</a><a class="btn ghost small" href="#/roadmap/${c.id}">${T("ロードマップ")}</a></p>` : `<p class="muted flat">${T("この試験の対応問題がまだ少ないため、模擬試験は用意できていません。")}</p>`}
      </div>
    </details>`;
  }

  /* ---------------------------------------- a drill / exam run */
  function startDrill(topic, ref) {
    const u = IG.drillUnit(`${topic}:${ref}`);
    if (!u.unit) return lost("#/learn");
    try {
      run = IG.drillRun(topic, ref);
    } catch (e) {
      return instead("#/learn");
    }
    openRunView(trackOf(topic), `#/learn/${topic}`);
    $("drillNotes").innerHTML =
      `<h2>${T("要点")}</h2><ul class="points">${u.unit.points.map((p) => `<li>${inlineCode(p, true)}</li>`).join("")}</ul>
      <h2>${T("出典（公式ドキュメント）")}</h2>${refLinks(topic, u.unit.refs)}
      <p class="muted flat">${esc(u.unit.goal)}</p>`;
    renderQuestion();
  }
  function startExam(certId, timed) {
    const c = IG.cert(certId);
    if (!c) return lost("#/learn");
    const cov = IG.certCoverage(c);
    try {
      run = (timed ? IG.timedExamRun : IG.examRun)(certId, Math.min(IG.EXAM_SIZE, cov.qs));
    } catch (e) {
      return instead("#/learn");
    }
    openRunView(trackOf(c.topic), `#/learn/${c.topic}`);
    $("drillNotes").innerHTML = `<h2>${esc(c.code)}</h2>
      <p class="flat">${esc(c.name)}<br><small class="muted">${esc(c.org)} · ${esc(IG.certLevels[c.level] || "")}</small></p>
      <p class="flat"><a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${T("公式の試験範囲")}</a></p>
      <p class="muted flat">${T("公式の配点に応じて、対応する問題集から {n} 問を出題します。合格ラインは {pass}% です。本番の形式・難易度を再現するものではありません。", { n: run.items.length, pass: Math.round(IG.EXAM_PASS * 100) })}</p>
      <p class="muted flat">${T("このゲームの対応範囲: 配点の {pct}%", { pct: cov.pct })}${cov.out ? T("（範囲外 {pct}%）", { pct: cov.out }) : ""}${cov.missing ? T("（未対応 {pct}%）", { pct: cov.missing }) : ""}</p>
      ${timed ? `<p class="flat timed-note">${T("本番モード: 制限時間 {min} 分。解説は最後にまとめて表示し、時間切れの問題は不正解になります。", { min: Math.round(run.meta.limit / 60) })}</p>` : ""}`;
    if (timed) startExamClock();
    renderQuestion();
  }
  // Leaving a mission for a drill: keep the session (and the screen) so it can be resumed.
  function stashMission() {
    if (!session || $("viewMission").hidden) return;
    stash = {
      id: session.m.id,
      session,
      out: $("termOut").innerHTML,
      events: $("eventList").innerHTML,
      history: term.history.slice(),
      leftAt: IG.clock.now(),
    };
  }
  function openRunView(tr, backHref) {
    stashMission();
    stopMission();
    showView("viewDrill");
    setNav("learn");
    renderProfile();
    const chip = $("drillChip");
    chip.textContent = (tr || {}).name || "LEARNING";
    chip.style.setProperty("--tc", (tr || {}).color || "#d9783f");
    $("drillTitle").textContent = run.meta.title;
    document.title = `${run.meta.title} | CoreLab`;
    $("drillBack").href = backHref;
    window.scrollTo(0, 0);
  }
  function renderQuestion() {
    if (!run) return;
    const total = run.items.length;
    if (!run.meta.timed) $("drillCount").textContent = `${Math.min(run.pos + 1, total)} / ${total}`;
    $("drillFill").style.width = `${(run.answers.length / total) * 100}%`;
    const it = run.current;
    const q = it.q;
    const answered = run.answers[run.pos];
    const choices = q.c
      ? `<ol class="choices">${it.order
          .map((orig, i) => {
            const cls = answered ? (orig === 0 ? "right" : answered.given === i ? "wrong" : "") : "";
            return `<li><button class="choice ${cls}" data-choice="${i}" ${answered ? "disabled" : ""}><span class="pick">${String.fromCharCode(65 + i)}</span><span>${esc(q.c[orig])}</span></button></li>`;
          })
          .join("")}</ol>${answered ? "" : `<p class="qkeys">${T("A〜D のキーで答え、Enter で次へ進めます。")}</p>`}`
      : `<form class="typed" id="typedForm"><label for="typedInput">${T("コマンドを入力")}</label>
         <input id="typedInput" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="${T("例")}: kubectl get pods" ${answered ? "disabled" : ""} value="${answered ? esc(String(answered.given)) : ""}">
         <button class="btn primary small" type="submit" ${answered ? "disabled" : ""}>${T("回答する")}</button></form>`;
    $("drillMain").innerHTML = `
      <article class="qcard">
        <p class="qnum">${T("第 {n} 問", { n: run.pos + 1 })}${it.domain ? ` <span class="qdomain">${esc(it.domain)}</span>` : ""}${q.c ? "" : ` <span class="qdomain">${T("記述")}</span>`}</p>
        <h2 class="qtext">${inlineCode(q.q, true)}</h2>
        ${q.code ? `<pre class="qcode">${esc(q.code)}</pre>` : ""}
        ${choices}
        <div class="feedback" id="feedback"></div>
      </article>`;
    if (answered) showFeedback(answered);
    else if (!q.c) {
      const i = $("typedInput");
      if (!ONE_COLUMN.matches) i.focus();
    }
    // the verdict in view, the next question from its first line: on a phone they are more than a screen apart
    const box = $("drillMain");
    if (answered) $("feedback").scrollIntoView({ block: "nearest" });
    else if (
      run.pos &&
      box.getBoundingClientRect().top < document.querySelector(".topbar").getBoundingClientRect().bottom
    )
      box.scrollIntoView({ block: "start" });
  }
  function showFeedback(a) {
    const last = run.answers.length >= run.items.length;
    $("feedback").innerHTML = `
      <p class="verdict ${a.correct ? "ok" : "ng"}" id="verdict">${a.correct ? `✔ ${T("正解")}` : `✘ ${T("不正解")}`}${a.correct ? "" : `　${T("正解")}: <code>${esc(a.expected)}</code>`}</p>
      <p class="why">${inlineCode(a.item.q.x, true)}</p>
      ${a.ref ? `<p class="src">${T("出典")}: <a href="${esc(a.ref.url)}" target="_blank" rel="noopener noreferrer">${esc(a.ref.title)}</a></p>` : ""}
      <button class="btn primary small" id="nextQ" aria-describedby="verdict">${last ? T("結果を見る") : `${T("次の問題")} →`}</button>`;
    $("nextQ").focus({ preventScroll: true });
  }
  function answerCurrent(v) {
    if (!run || run.answers[run.pos]) return;
    const a = run.answer(v);
    if (!a) return;
    const box = progress.srsAnswer(a.item.q, a.correct); // a question answered wrong comes back later
    if (box && box.box === 1 && !a.correct) a.srs = true;
    progress.save();
    if (run.meta.timed) return advance(); // the clock is on: explanations come at the end
    renderQuestion();
  }
  // Timed mock exam: the time left in the counter, and the end when it runs out
  let examClock = null;
  function startExamClock() {
    clearInterval(examClock);
    const r = run;
    const show = () => {
      if (run !== r || $("viewDrill").hidden || r.done) {
        clearInterval(examClock);
        return;
      }
      const left = Math.max(0, r.meta.limit - Math.round((Date.now() - r.startedAt) / 1000));
      $("drillCount").textContent = `${Math.min(r.pos + 1, r.items.length)} / ${r.items.length} · ⏱ ${fmtTime(left)}`;
      $("drillCount").classList.toggle("low", left <= 60);
      if (!left) {
        clearInterval(examClock);
        r.timeUp();
        toast(T("時間切れです。残りの問題は不正解になりました。"));
        showRunResult();
      }
    };
    show();
    examClock = setInterval(show, 1000);
  }
  function advance() {
    if (!run) return;
    if (run.next()) {
      renderQuestion();
      return;
    }
    showRunResult();
  }
  function showRunResult() {
    clearInterval(examClock);
    $("drillCount").classList.remove("low");
    if (run.meta.practice) return showPracticeResult();
    const res = run.result();
    const rec = progress.recordRun(run, res); // a review of missed questions records nothing
    renderProfile();
    const review = !!run.meta.review;
    const meta = review ? run.meta.from : run.meta;
    const exam = meta.kind === "exam";
    const cert = exam ? meta.cert : null;
    const topic = exam ? cert.topic : meta.topic;
    const d = IG.drills[topic];
    const nextLevel = !exam && meta.unit.n ? d.levels.find((l) => l.n === Number(meta.unit.n) + 1) : null;
    $("drillFill").style.width = "100%";
    $("drillMain").innerHTML = `
      <article class="qcard result-card">
        <p class="kicker">${review ? "REVIEW" : exam ? "MOCK EXAM RESULT" : "DRILL RESULT"}</p>
        <h2>${review ? (res.passed ? T("全問正解！") : T("あと少し")) : res.passed ? T("合格！") : T("もう一歩")} <span class="score">${res.score} / ${res.total}（${pct(res.pct)}）</span></h2>
        <p class="muted flat">${review ? T("間違えた問題の解き直し（記録には残りません） · 所要 {time}", { time: fmtTime(res.time) }) : T("合格ライン {pass}% · 所要 {time}", { pass: Math.round(run.meta.pass * 100), time: fmtTime(res.time) })}${rec.gain ? ` · ${T("獲得 +{xp} XP", { xp: rec.gain })}` : ""}</p>
        ${rec.rankUp ? `<p class="levelup">🎉 ${T("ランクアップ！「{rank}」になりました", { rank: esc(rec.rankUp.name) })}</p>` : ""}
        ${rec.newBadges.map((b) => `<p class="levelup">${T("バッジ獲得")}: ${esc(IG.badges[b].name)}</p>`).join("")}
        ${exam && !review ? domainTable(run) : ""}
        ${
          res.missed.length
            ? `<h3>${T("間違えた問題（{n}）", { n: res.missed.length })}</h3>
          <ol class="missed">${res.missed.map((m) => `<li><b>${inlineCode(m.item.q.q, true)}</b><span class="ans">${T("正解")}: <code>${esc(m.expected)}</code></span><span class="why">${inlineCode(m.item.q.x)}</span>${m.ref ? `<a href="${esc(m.ref.url)}" target="_blank" rel="noopener noreferrer">${esc(m.ref.title)}</a>` : ""}</li>`).join("")}</ol>`
            : `<p class="flat">${T("全問正解です。")}</p>`
        }
        <footer class="result-actions">
          ${res.missed.length ? `<button class="btn primary small" id="reviewRun">${T("間違えた {n} 問だけ解き直す", { n: res.missed.length })}</button>` : ""}
          <button class="btn ${res.missed.length ? "ghost" : "primary"} small" id="retryRun">${review ? T("全問をもう一度") : T("もう一度")}</button>
          ${nextLevel ? `<a class="btn ghost small" href="#/drill/${topic}/${nextLevel.n}">${T("次のレベル")}: Lv${nextLevel.n} ${esc(nextLevel.title)}</a>` : ""}
          ${exam ? "" : `<a class="btn ghost small" href="#/learn/${topic}">${T("{track}の一覧へ", { track: esc((trackOf(topic) || {}).name || "") })}</a>`}
          ${exam ? `<a class="btn ghost small" href="#/learn/${topic}#cert-${cert.id}">${T("試験範囲に戻る")}</a>` : ""}
          ${exam && IG.roadmap(cert.id, progress) ? `<a class="btn ghost small" href="#/roadmap/${cert.id}">${T("ロードマップ")}</a>` : ""}
          ${stash ? `<a class="btn ghost small" href="#/play/${stash.id}">${T("ミッションに戻る")}: ${esc((IG.mission(stash.id) || {}).title || "")}</a>` : ""}
        </footer>
      </article>`;
    if ($("reviewRun"))
      $("reviewRun").onclick = () => {
        run = IG.reviewRun(run);
        $("drillTitle").textContent = run.meta.title;
        window.scrollTo(0, 0);
        renderQuestion();
      };
    $("retryRun").onclick = route;
  }

  // Right answers per official domain, after a mock exam
  function domainTable(r) {
    const rows = r.byDomain().filter((d) => d.name);
    if (rows.length < 2) return "";
    return `<h3>${T("出題範囲ごとの正答率")}</h3>
      <table class="dom-table dom-score"><thead><tr><th>${T("出題範囲（公式）")}</th><th>${T("正解")}</th><th>${T("正答率")}</th></tr></thead>
      <tbody>${rows
        .map((d) => {
          const p = Math.round((d.right / d.all) * 100);
          return `<tr class="${p < IG.EXAM_PASS * 100 ? "weak" : ""}"><td>${esc(d.name)}</td><td>${d.right}/${d.all}</td><td><span class="cov"><i style="width:${p}%"></i><b>${p}%</b></span></td></tr>`;
        })
        .join("")}</tbody></table>`;
  }

  /* ---------------------------------------- the study loop: today's set, review, roadmaps, search */
  function studyView(title, lead, crumb) {
    stashMission();
    stopMission();
    run = null;
    showView("viewLearn");
    setNav("learn");
    renderProfile();
    window.scrollTo(0, 0);
    document.title = `${title} | CoreLab`;
    $("learnTitle").textContent = title;
    $("learnLead").textContent = lead;
    $("learnCrumb").hidden = false;
    $("learnCrumb").innerHTML = crumb || `<a href="#/learn">← ${T("ラーニング")}</a>`;
  }
  // The strip at the top of the learning page: today's set, the review queue, the streak, search
  function studyStrip() {
    const streak = progress.streak();
    const due = progress.srsDue().length;
    const done = progress.dailyDone();
    return `<div class="study-strip">
      <a class="study-tile ${done ? "done" : "todo"}" href="#/today"><b>${done ? "✔ " : ""}${T("今日の 5 問")}</b>
        <small>${streak ? T("{n} 日連続", { n: streak }) : T("毎日 5 問、全分野から")}</small></a>
      <a class="study-tile ${due ? "todo" : ""}" href="#/today"><b>${T("復習 {n} 問", { n: due })}</b>
        <small>${due ? T("間違えた問題が戻ってきました") : progress.srsCount() ? T("次の復習を待っています（{n} 問）", { n: progress.srsCount() }) : T("間違えた問題は 1・2・4・8・16 日後に出ます")}</small></a>
      <form class="study-tile find" id="searchAllForm" role="search">
        <label for="searchAllQ"><b>${T("すべてから探す")}</b><small>${T("ミッション・学習問題・資格・コマンド")}</small></label>
        <span><input type="search" id="searchAllQ" placeholder="${T("例: SELinux、ロールバック、S3")}" autocomplete="off" spellcheck="false" enterkeyhint="search"><button type="submit" aria-label="${T("検索")}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg></button></span>
      </form>
    </div>
    <h2 class="section-label big">${T("資格別ロードマップ")}</h2>
    <div class="roadmap-cards">${IG.roadmaps
      .map((id) => {
        const r = IG.roadmap(id, progress);
        if (!r) return "";
        return `<a class="roadmap-card" href="#/roadmap/${id}" style="--tc:${(trackOf(r.cert.topic) || {}).color}">
          <span class="cert-code">${esc(r.cert.code)}</span><span><b>${esc(r.cert.name)}</b>
          <small>${r.done ? T("完走") : r.next ? `${T("次")}: ${esc(r.next.label)}` : ""}</small></span>
          <span class="cov"><i style="width:${r.pct}%"></i><b>${r.pct}%</b></span></a>`;
      })
      .join("")}</div>`;
  }
  function showToday() {
    studyView(
      T("今日の学習"),
      T(
        "全分野から毎日 5 問。間違えた問題は 1・2・4・8・16 日後にもう一度出て、5 回続けて正解すると覚えたことになります。",
      ),
    );
    const d = progress.daily();
    const streak = progress.streak();
    const done = progress.dailyDone();
    const due = progress.srsDue();
    const boxes = [1, 2, 3, 4, 5].map((b) => Object.values(progress.srs()).filter((r) => r.box === b).length);
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const key = IG.dayKey(IG.clock.now() - i * 864e5);
      const on = d.last && IG.dayNum(d.last) - IG.dayNum(key) >= 0 && IG.dayNum(d.last) - IG.dayNum(key) < streak;
      const at = new Date(`${key}T00:00:00Z`);
      const lang = IG.i18n.lang;
      const say = (o) => new Intl.DateTimeFormat(lang, { timeZone: "UTC", ...o }).format(at);
      days.push(
        `<li class="${on ? "on" : ""} ${i ? "" : "now"}"${i ? "" : ' aria-current="date"'}><span aria-hidden="true">${say({ weekday: lang === "zh-TW" ? "narrow" : "short" })}<b>${Number(key.slice(8))}</b></span><span class="sr-only">${say({ month: "long", day: "numeric", weekday: "long" })}: ${on ? T("解いた日") : T("解いていない日")}</span></li>`,
      );
    }
    $("learnBody").innerHTML = `
      <dl class="hero-stats learn-stats">
        <div><dt>${T("連続日数")}</dt><dd>${streak}</dd></div>
        <div><dt>${T("最長")}</dt><dd>${d.best || 0}</dd></div>
        <div><dt>${T("覚えた問題")}</dt><dd>${progress.data.learnt || 0}</dd></div>
      </dl>
      <ol class="streak-week" aria-label="${T("この 7 日間")}">${days.join("")}</ol>
      <div class="units">
        <article class="unit ${done ? "passed" : ""}">
          <header><span class="unit-badge">☀</span><div><h3>${T("今日の 5 問")}</h3><small>${T("日付で決まる 5 問（全分野・入門〜応用）。毎日解くと連続日数が伸びます。")}</small></div>
          <span class="unit-stat">${done ? T("今日は解きました") : T("未挑戦")}</span></header>
          <footer><a class="btn primary small" href="#/daily">${done ? T("もう一度解く") : T("はじめる")}</a></footer>
        </article>
        <article class="unit ${due.length ? "" : "passed"}">
          <header><span class="unit-badge">↻</span><div><h3>${T("復習 {n} 問", { n: due.length })}</h3><small>${T("間違えた問題が、忘れかけたころに戻ってきます。")}</small></div>
          <span class="unit-stat">${due.length ? T("期限が来た問題 {n}", { n: due.length }) : T("今日の復習はありません")}</span></header>
          <ol class="srs-boxes" aria-label="${T("復習の段階")}">${boxes.map((n, i) => `<li><b>${n}</b><span>${T("{d} 日後", { d: IG.SRS_DAYS[i] })}</span></li>`).join("")}</ol>
          <footer>${due.length ? `<a class="btn primary small" href="#/review">${T("復習する（{n} 問）", { n: Math.min(due.length, IG.SRS_MAX) })}</a>` : `<a class="btn ghost small" href="#/learn">${T("学習問題を解く")}</a>`}</footer>
        </article>
      </div>`;
  }
  function startPractice(r, back) {
    if (!r) return instead("#/today");
    run = r;
    openRunView(null, back);
    $("drillNotes").innerHTML =
      r.meta.kind === "daily"
        ? `<h2>${T("今日の 5 問")}</h2><p class="flat">${esc(r.meta.day)}</p><p class="muted flat">${T("全分野から日付で選ばれた 5 問です。解き終えると連続日数が伸びます。")}</p>`
        : `<h2>${T("今日の復習")}</h2><p class="muted flat">${T("正解するたびに次の出題が 1 → 2 → 4 → 8 → 16 日後へ延び、間違えると 1 日後に戻ります。")}</p>`;
    renderQuestion();
  }
  function showPracticeResult() {
    const res = run.result();
    const daily = run.meta.kind === "daily";
    const day = daily ? progress.recordDaily(run.meta.day) : null;
    const badges = progress.studyBadges();
    progress.save();
    renderProfile();
    $("drillFill").style.width = "100%";
    $("drillMain").innerHTML = `
      <article class="qcard result-card">
        <p class="kicker">${daily ? "DAILY" : "REVIEW"}</p>
        <h2>${res.score === res.total ? T("全問正解！") : T("おつかれさまでした")} <span class="score">${res.score} / ${res.total}</span></h2>
        ${day && day.first ? `<p class="levelup">🔥 ${T("{n} 日連続", { n: day.streak })}</p>` : ""}
        ${badges.map((b) => `<p class="levelup">${T("バッジ獲得")}: ${esc(IG.badges[b].name)}</p>`).join("")}
        ${res.missed.length ? `<p class="flat">${T("間違えた {n} 問は明日の復習に入りました。", { n: res.missed.length })}</p>` : ""}
        ${res.missed.length ? `<ol class="missed">${res.missed.map((m) => `<li><b>${inlineCode(m.item.q.q, true)}</b><span class="ans">${T("正解")}: <code>${esc(m.expected)}</code></span><span class="why">${inlineCode(m.item.q.x)}</span></li>`).join("")}</ol>` : ""}
        <footer class="result-actions"><a class="btn primary small" href="#/today">${T("今日の学習へ")}</a><a class="btn ghost small" href="#/learn">${T("ラーニング")}</a></footer>
      </article>`;
  }
  function showRoadmap(certId) {
    const r = IG.roadmap(certId, progress);
    if (!r) return lost("#/learn");
    const tr = trackOf(r.cert.topic) || {};
    studyView(
      T("{cert} ロードマップ", { cert: r.cert.code }),
      T("{name} に向けて、基礎 → 実務 → 試験範囲の補講 → 演習 → 模擬試験の順に進めます。", { name: r.cert.name }),
      `<a href="#/learn">← ${T("ラーニング")}</a><a href="#/learn/${r.cert.topic}#cert-${r.cert.id}">${T("試験範囲")}</a>`,
    );
    const href = (i) =>
      i.kind === "unit"
        ? `#/drill/${i.topic}/${refToUrl(i.ref.split(":")[1])}`
        : i.kind === "mission"
          ? `#/play/${i.id}`
          : i.kind === "timed"
            ? `#/exam/${i.id}/timed`
            : `#/exam/${i.id}`;
    $("learnBody").innerHTML = `
      <dl class="hero-stats learn-stats">
        <div><dt>${T("進み具合")}</dt><dd>${r.pct}%</dd></div>
        <div><dt>${T("終えたステップ")}</dt><dd>${r.count.done}/${r.count.all}</dd></div>
        <div><dt>${T("模擬試験")}</dt><dd>${progress.examPassed(r.cert.id) ? T("合格") : T("未合格")}</dd></div>
      </dl>
      ${r.next ? `<p class="go"><a class="btn primary" href="${href(r.next)}">${T("次にやること")}: ${esc(r.next.label)}</a></p>` : `<p class="levelup">🗺 ${T("このロードマップを完走しました。")}</p>`}
      <ol class="roadmap" style="--tc:${tr.color || "#d9783f"}">${r.steps
        .map(
          (
            st,
            n,
          ) => `<li class="${st.items.every((i) => i.done) ? "done" : ""}"><h3><span>${n + 1}</span>${esc(st.title)}</h3>
          <ul>${st.items.map((i) => `<li class="${i.done ? "done" : ""}"><a href="${href(i)}">${i.done ? "✔" : "○"} ${esc(i.label)}</a></li>`).join("")}</ul></li>`,
        )
        .join("")}</ol>`;
  }
  function showSearch(q) {
    studyView(T("すべてから探す"), T("ミッション・学習問題・資格・コマンド辞典をまとめて検索します。"));
    const r = IG.searchAll(q);
    const n = r.missions.length + r.units.length + r.questions.length + r.certs.length + r.commands.length;
    const sec = (title, list, row) =>
      list.length
        ? `<h2 class="section-label big">${title}（${list.length}）</h2><ul class="search-hits">${list.map(row).join("")}</ul>`
        : "";
    const tname = (t) => esc((trackOf(t) || {}).short || (trackOf(t) || {}).name || "");
    const codes = (s) =>
      esc(s)
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/`/g, ""); // (an excerpt can end inside one)
    const commands = sec(T("コマンド辞典"), r.commands, (h) =>
      h.kind === "task"
        ? `<li><a href="#/ref/t/${encodeURIComponent(h.item.id)}"><b>${esc(h.item.q)}</b><small><code>${esc(h.item.do[0][0])}</code></small></a></li>`
        : `<li><a href="#/ref/c/${encodeURIComponent(h.item.name)}"><b><code>${esc(h.item.name)}</code></b><small>${esc(IG.cmdref.lead(h.item.ja))}</small></a></li>`,
    );
    const named = IG.cmdref.get(q.trim().toLowerCase()); // "df": what it is, before the questions it comes up in
    $("learnBody").innerHTML = `
      <form class="search-page find" id="searchAllForm" role="search">
        <input type="search" id="searchAllQ" value="${esc(q)}" placeholder="${T("例: SELinux、ロールバック、S3")}" aria-label="${T("すべてから探す")}" autocomplete="off" spellcheck="false" enterkeyhint="search">
        <button class="btn primary small" type="submit">${T("検索")}</button>
      </form>
      ${
        q.trim() && !n
          ? `<p>${T("「{q}」に当てはまるものが見つかりませんでした。", { q: esc(q) })}</p>
      <p class="muted">${T("言い換えると見つかることがあります（例:「消したい」→「削除」、「重い」→「CPU」「負荷」）。コマンド名の一部でも探せます。")}</p>`
          : ""
      }
      ${named ? commands : ""}
      ${sec(T("ミッション"), r.missions, (h) => `<li><a href="#/play/${h.id}"><b>${esc(h.title)}</b><small>${esc(h.text)}</small></a></li>`)}
      ${sec(T("問題集"), r.units, (h) => `<li><a href="#/drill/${h.topic}/${refToUrl(h.ref.split(":")[1])}"><b>${tname(h.topic)} · ${esc(h.title)}</b><small>${esc(h.text)}</small></a></li>`)}
      ${sec(T("学習問題"), r.questions, (h) => `<li><a href="#/q/${encodeURIComponent(h.id)}"><b>${codes(h.title)}</b><small>${tname(h.topic)} · ${codes(h.text)}</small></a></li>`)}
      ${sec(T("資格"), r.certs, (h) => `<li><a href="#/learn/${h.topic}#cert-${h.id}"><b>${esc(h.title)}</b><small>${esc(h.text)}</small></a></li>`)}
      ${named ? "" : commands}`;
    if (!q.trim()) $("searchAllQ").focus();
  }
  // One question on its own (from the search): asked as a one-question practice run
  function startOneQuestion(id) {
    const v = IG.question(id);
    if (!v) return lost("#/learn");
    run = new IG.Run(
      [{ q: v.q, topic: v.topic, order: v.q.c ? v.q.c.map((_, i) => i).sort(() => Math.random() - 0.5) : null }],
      {
        kind: "one",
        key: "one",
        title: IG.unitName(v.unit),
        pass: 1,
        practice: true,
      },
    );
    openRunView(trackOf(v.topic), `#/learn/${v.topic}`);
    $("drillNotes").innerHTML =
      `<h2>${T("要点")}</h2><ul class="points">${v.unit.points.map((p) => `<li>${inlineCode(p, true)}</li>`).join("")}</ul>
      <p class="flat"><a href="#/drill/${v.topic}/${refToUrl(IG.unitRef(v.topic, v.unit).split(":")[1])}">${T("この問題集を最初から解く")}</a></p>`;
    renderQuestion();
  }
  document.addEventListener("submit", (e) => {
    const f = /** @type {HTMLElement} */ (e.target);
    if (!f || f.id !== "searchAllForm") return;
    e.preventDefault();
    const q = /** @type {HTMLInputElement} */ ($("searchAllQ")).value.trim();
    location.hash = `#/search?q=${encodeURIComponent(q)}`;
  });

  /* ------------------------------------------------------------ mission */
  function stopMission() {
    clearInterval(tick);
    tick = null;
    $("missionTip").hidden = true;
    if ($("terminal").classList.contains("max")) toggleMax(false);
  }
  function openMission(id, restart) {
    const m = IG.mission(id);
    if (!m) return lost("#/");
    // Back from a drill: pick the mission up where it was left, and do not count the time away.
    const resume = !restart && stash && stash.id === id ? stash : null;
    stopMission();
    closeAllModals();
    if (!progress.data.seenIntro) {
      progress.data.seenIntro = true;
      progress.save();
    }
    run = null;
    if (resume) {
      session = resume.session;
      session.startedAt += IG.clock.now() - resume.leftAt;
    } else {
      stash = null;
      IG.clock.offset = 0;
      session = new IG.Session(m);
    }
    showView("viewMission");
    setNav(m.sandbox ? "sandbox" : m.custom ? "make" : "home");
    document.title = `${m.title} | CoreLab`;
    renderProfile();
    const t =
      trackOf(m.track) ||
      (m.custom ? { name: "MY MISSION", color: "#7c6cd9" } : { name: "FREE LAB", color: "#d9783f" });
    const chip = $("mTrack");
    chip.textContent = t.name;
    chip.style.setProperty("--tc", t.color);
    $("mTitle").textContent = m.title;
    $("mStory").innerHTML = m.story.map((p) => `<p>${inlineCode(p)}</p>`).join("");
    $("storyBox").open = true;
    $("sandboxNote").hidden = !m.sandbox;
    $("mStars").hidden = !!m.sandbox;
    $("showSolution").hidden = !!m.sandbox;
    renderObjectives();
    renderNeedKnow(m);
    renderCheat();
    if (resume) {
      $("eventList").innerHTML = resume.events;
      $("termOut").innerHTML = resume.out;
      term.history = resume.history;
      term.idx = resume.history.length;
      term.pending = null;
      term.search = null;
      addEvent(T("学習問題から戻りました（環境はそのままです）"), "INFO");
    } else {
      $("eventList").innerHTML = "";
      session.world.listeners.push((e) => addEvent(e.msg, e.level));
      addEvent(m.sandbox ? T("フリーラボを起動しました") : `${T("ミッション開始")}: ${m.title}`, "INFO");
      $("termOut").innerHTML = "";
      printLine("sys", T("CoreLab 訓練シェルに接続しました（すべてブラウザ内のシミュレーションです）"));
      printLine(
        "sys",
        m.sandbox
          ? T("help でコマンド一覧 · Ctrl+K でコマンド辞典。README.md に例があります。")
          : T("help でコマンド一覧 · Tab で補完 · Ctrl+K でコマンド辞典 · 「目標」をすべて達成するとクリア"),
      );
      term.history = [];
      term.idx = 0;
      term.pending = null;
      term.search = null;
    }
    updatePrompt();
    waitForAnswer();
    if (session.shell.editing) openEditor(session.shell.editing.req); // left with the editor open
    if (!missionView)
      missionView = new IG.DC.View($("dcMission"), {
        compact: true,
        over: document.querySelector(".dc-panel .legend"),
        onHover: (h) => missionTip(h),
      });
    missionView.setScene(IG.DC.sceneFromWorld(session.world));
    requestAnimationFrame(() => missionView.resize());
    setDcView(dcView);
    tick = setInterval(onTick, 500);
    onTick();
    $("termInput").value = "";
    $("termInput").placeholder = promptHint();
    if (document.activeElement && ONE_COLUMN.matches) /** @type {HTMLElement} */ (document.activeElement).blur();
    const line = firstLine && firstLine.id === id ? firstLine.line : "";
    firstLine = null;
    if (line) submit(line);
    /* In one column the terminal is under the briefing. Who typed the first command on the home's desk has read the
       briefing there, and waits for the answer. */
    const settle = () => (line && ONE_COLUMN.matches ? $("terminal").scrollIntoView() : window.scrollTo(0, 0));
    settle();
    requestAnimationFrame(settle);
    if (!ONE_COLUMN.matches) setTimeout(() => $("termInput").focus({ preventScroll: true }), 50);
  }
  function onTick() {
    if (!session) return;
    const el = session.elapsed();
    $("mTimer").textContent = fmtTime(el);
    $("mHints").textContent = session.hintsUsed;
    if (!session.m.sandbox) {
      const r = session.result;
      let stars = r
        ? r.stars
        : 3 - (session.hintsUsed > 0 ? 1 : 0) - (session.hintsUsed > 2 || el > session.m.par ? 1 : 0);
      if (session.gaveUp) stars = 0;
      $("mStars").innerHTML = starText(Math.max(session.gaveUp ? 0 : 1, stars));
      $("mStars").title = T("目標時間 {time} · ヒントを使うと★が減ります", { time: fmtTime(session.m.par) });
    }
    duty.tick(session);
    $("viewMission").classList.toggle("fixed", session.completed);
    $("viewMission").classList.toggle("late", !session.completed && !session.m.sandbox && el > session.m.par);
    missionView && missionView.setScene(IG.DC.sceneFromWorld(session.world));
    if (dcView === "map") drawMap();
    else if (dcView === "monitor" && dash) dash.update();
  }
  /* LIVE VIEW: the racks (canvas), the network map or the monitoring dashboard (ui/observe.js) */
  let dcView = (storage && storage.getItem("corelab.dcView")) || "racks";
  let dash = null;
  let mapSvg = "";
  function setDcView(v) {
    if (!["racks", "map", "monitor"].includes(v)) v = "racks";
    dcView = v;
    try {
      storage && storage.setItem("corelab.dcView", v);
    } catch (e) {
      /* private mode */
    }
    document
      .querySelectorAll(".dc-views button")
      .forEach((/** @type {HTMLElement} */ b) => b.setAttribute("aria-selected", String(b.dataset.view === v)));
    const panel = /** @type {HTMLElement} */ (document.querySelector(".dc-panel"));
    panel.dataset.view = v;
    $("dcMission").hidden = v !== "racks";
    $("netMap").hidden = v !== "map";
    $("monView").hidden = v !== "monitor";
    if (!session) return;
    if (v === "racks") requestAnimationFrame(() => missionView && missionView.resize());
    if (v === "map") {
      mapSvg = "";
      drawMap();
    }
    if (v === "monitor") {
      if (!dash) dash = new IG.Observe.Dashboard($("monView"));
      dash.show(session.world);
    }
  }
  function drawMap() {
    const el = $("netMap");
    const svg = IG.Observe.netmap(session.world, el.clientWidth - 2);
    if (svg !== mapSvg) el.innerHTML = mapSvg = svg;
  }
  /** A goal's hints: those already opened, and the button for the next one (after the last hint, the answer). */
  function hintsOf(i) {
    const o = session.m.objectives[i];
    const seen = session.hintsShown[i],
      left = o.hints.length - seen,
      all = o.hints.length + 1;
    const opened = o.hints
      .slice(0, seen)
      .map(
        (h, k) =>
          `<div class="hint"><span class="hint-stage">${T("ヒント {n}/{all}", { n: k + 1, all })}</span>${inlineCode(h)}</div>`,
      );
    const answer = session.answersShown[i] ? session.answerFor(i) : null;
    if (answer && answer.length)
      opened.push(
        `<div class="hint answer"><span class="hint-stage">${T("答え")}</span>${answer.map((c) => `<code data-cmd="${esc(c)}" title="${T("クリックでターミナルに入力")}">${esc(c)}</code>`).join("")}</div>`,
      );
    let next = "";
    if (left > 0 && !session.done[i])
      next = `<button class="hint-btn" data-hint="${i}" title="${T("ヒントを見ると評価の★が減ります")}">${seen ? T("次のヒント（{n}/{all}）", { n: seen + 1, all }) : T("ヒントを見る（残り {n}）", { n: all })}</button>`;
    else if (!left && !session.done[i] && !session.answersShown[i] && !session.m.sandbox)
      next = `<button class="hint-btn" data-answer="${i}" title="${T("答えを見るとヒント 2 回分として数えます")}">${T("答えを見る（{n}/{all}）", { n: all, all })}</button>`;
    return { opened, next };
  }
  function renderObjectives() {
    const m = session.m;
    $("mProgress").textContent = `${session.done.filter(Boolean).length}/${m.objectives.length}`;
    $("mObjectives").innerHTML = m.objectives
      .map((o, i) => {
        const { opened, next } = hintsOf(i);
        return `<li class="obj ${session.done[i] ? "done" : ""}" id="obj${i}">
        <div class="obj-head"><span class="obj-check">${session.done[i] ? "✓" : i + 1}</span><div><strong>${esc(o.title)}</strong><small>${esc(o.detail)}</small></div></div>
        <div class="obj-hints">${opened.join("")}${next}</div></li>`;
      })
      .join("");
    renderGoal();
  }
  /* The goal at hand, over the terminal's lines: on a phone and in the large terminal the list of goals is out of sight
     (css: .term-goal). The newest hint is read here too. */
  function renderGoal() {
    const m = session.m,
      i = session.done.indexOf(false);
    $("termGoal").hidden = m.sandbox || i < 0;
    if ($("termGoal").hidden) return void ($("termGoal").textContent = ""); // not the goal of the mission before
    const { opened, next } = hintsOf(i);
    const out = $("termOut"),
      atEnd = out.scrollHeight - out.scrollTop - out.clientHeight < 8;
    $("termGoal").innerHTML =
      `<p><b>${T("目標 {n}/{all}", { n: i + 1, all: m.objectives.length })}</b> ${esc(m.objectives[i].title)}</p>${opened.slice(-1).join("")}${next}`;
    if (atEnd) out.scrollTop = out.scrollHeight; // a hint takes lines from the terminal: the last ones stay in sight
  }
  // Drills whose level lists this mission, shown under the objectives.
  function renderNeedKnow(m) {
    const links = IG.drillsForMission(m.id);
    $("needKnow").hidden = !links.length;
    if (!links.length) return;
    $("needLinks").innerHTML =
      links
        .map(({ topic, level }) => {
          const tr = trackOf(topic) || {};
          const s = unitStat(topic, level);
          return `<a class="need-link ${s.cls}" href="#/drill/${topic}/${level.n}" style="--tc:${tr.color || "#d9783f"}">
        <span class="need-lv">Lv${level.n}</span>
        <span><strong>${esc(level.title)}</strong><small>${esc(tr.short || topic)} · ${T("{n} 問", { n: level.qs.length })} · ${esc(s.label)}</small></span></a>`;
        })
        .join("") +
      `<a class="need-link more" href="#/learn/${m.track || links[0].topic}"><span class="need-lv">＋</span><span><strong>${T("この分野の学習問題すべて")}</strong><small>${T("資格の試験範囲・模擬試験もここから")}</small></span></a>`;
  }
  // 早見表: each toolset present in this mission's world, from the command dictionary
  function renderCheat() {
    const R = IG.cmdref,
      f = session.world.features;
    const groups = R.topics.filter((t) => R.cheats[t] && R.topicOn(t, f));
    $("tabCheat").innerHTML =
      `<button type="button" class="btn ghost small cheat-search" data-open-ref>⌕ ${T("コマンド辞典で探す")} <kbd>Ctrl K</kbd></button>
      <div class="cheat">${groups.map((t) => `<h3>${esc(trackOf(t).label)}</h3><dl>${R.cheats[t].map(([c, d]) => `<dt data-cmd="${esc(c)}" title="${T("クリックで入力")}">${esc(c)}</dt><dd>${esc(d)}</dd>`).join("")}</dl>`).join("")}</div>`;
  }
  function addEvent(msg, level) {
    const li = document.createElement("li");
    li.className = level;
    const t = document.createElement("time");
    t.textContent = new Date().toLocaleTimeString("ja-JP", { hour12: false });
    const s = document.createElement("span");
    s.textContent = msg;
    li.append(t, s);
    const list = $("eventList");
    list.prepend(li);
    while (list.children.length > 80) list.lastChild.remove();
  }
  function missionTip(h) {
    const tip = $("missionTip");
    if (!h) {
      tip.hidden = true;
      return;
    }
    tip.innerHTML = `<strong>${esc(h.rack.label)}</strong>${h.zone ? `<small style="color:var(--dim)">${esc(h.zone.label)}</small>` : ""}${
      h.rack.info && h.rack.info.length
        ? `<ul>${h.rack.info
            .slice(0, 12)
            .map((i) => `<li>${esc(i)}</li>`)
            .join("")}</ul>`
        : ""
    }`;
    tip.hidden = false;
    // the pointer counts the window's own pixels, a length those of the chosen text size (--zoom, home-page common.css)
    const length = (n) => `${n}px / var(--zoom, 1)`;
    tip.style.left = `clamp(8px, calc(${length(h.x)} + 14px), calc(100% - 312px))`;
    // in the lower half of the window a long list has no room under the pointer
    const over = h.y > window.innerHeight / 2;
    tip.style.top = over ? "auto" : `calc(${length(h.y)} + 14px)`;
    tip.style.bottom = over ? `calc(100% - ${length(h.y)} + 14px)` : "auto";
  }

  /* ------------------------------------------------------------ terminal */
  const HL =
    /(\b(?:CrashLoopBackOff|ImagePullBackOff|ErrImagePull|CreateContainerConfigError|NotReady|FailedScheduling|Unauthorized|Forbidden|NXDOMAIN|AccessDenied)\b|\bExited \(\d+\)|\b(?:Error|ERROR|Failed|failed|FAILURE)\b)|(\b(?:Pending|ContainerCreating|Terminating|SchedulingDisabled|Warning|WARN|WARNING!?|DiskPressure)\b)|(\b(?:Running|Completed|Succeeded|Login Succeeded|Login successful|successfully rolled out|ACTIVE|healthy)\b|\bUp \d+ \w+)/g;
  function highlight(text) {
    return text
      .split("\n")
      .map((line) => {
        const e = esc(line);
        if (/^ℹ/.test(line)) return `<span class="s-info">${e}</span>`;
        if (/^\s*#/.test(line)) return `<span class="s-dim">${e}</span>`;
        return e.replace(
          HL,
          (m, bad, warn, good) => `<span class="${bad ? "s-bad" : warn ? "s-warn" : "s-ok"}">${m}</span>`,
        );
      })
      .join("\n");
  }
  // ANSI SGR (colour) sequences emitted by ls/grep/tree --color → spans
  const ANSI_FG = {
    30: "k",
    31: "r",
    32: "g",
    33: "y",
    34: "b",
    35: "m",
    36: "c",
    37: "w",
    90: "k",
    91: "r",
    92: "g",
    93: "y",
    94: "b",
    95: "m",
    96: "c",
    97: "w",
  };
  function ansi(text) {
    let html = "",
      open = false;
    const parts = String(text).split(/\x1b\[([\d;]*)m(?:\x1b\[K)?/);
    for (let i = 0; i < parts.length; i++) {
      if (i % 2 === 0) {
        html += esc(parts[i]);
        continue;
      }
      if (open) {
        html += "</span>";
        open = false;
      }
      const codes = parts[i].split(";").filter(Boolean).map(Number);
      if (!codes.length || codes.every((c) => c === 0)) continue;
      const cls = codes
        .map((c) => (c === 1 ? "a-bold" : ANSI_FG[c] ? "a-" + ANSI_FG[c] : c >= 40 && c <= 47 ? "a-bg" : ""))
        .filter(Boolean)
        .join(" ");
      html += `<span class="${cls}">`;
      open = true;
    }
    return html + (open ? "</span>" : "");
  }
  /** Whether an output is a table: after a gap, words start (or numbers end) at the same column in most of its lines.
   *  A table scrolls sideways on a narrow screen; anything else (log lines, a manual) wraps at the edge. */
  function isTable(text) {
    const lines = text
      .replace(/\x1b\[[\d;]*[mK]/g, "")
      .split("\n")
      .filter((l) => l.trim())
      .slice(0, 200);
    const at = new Map();
    for (const l of lines)
      for (const m of l.matchAll(/(?<=\S)( {2,}|\t+)(\S+)/g)) {
        const from = m.index + m[1].length;
        for (const key of [from, `to ${from + m[2].length}`]) at.set(key, (at.get(key) || 0) + 1);
      }
    return Math.max(0, ...at.values()) >= Math.max(2, lines.length * 0.4);
  }
  function printLine(cls, text, raw) {
    const out = $("termOut");
    const div = document.createElement("div");
    div.className = cls;
    if (cls === "out" && !isTable(text)) div.className += " prose";
    if (raw) div.innerHTML = raw;
    else if (cls === "out" || cls === "err") div.innerHTML = /\x1b\[/.test(text) ? ansi(text) : highlight(text);
    else div.textContent = text;
    out.appendChild(div);
    while (out.children.length > 800) out.firstChild.remove();
    out.scrollTop = out.scrollHeight;
  }
  function printChunks(chunks) {
    // merge consecutive chunks of the same kind; drop the final newline of each block
    const blocks = [];
    for (const c of chunks) {
      const cls = c.stream === "err" && c.failed !== false ? "err" : "out";
      const last = blocks[blocks.length - 1];
      if (last && last.cls === cls) last.text += c.text;
      else blocks.push({ cls, text: c.text });
    }
    for (const b of blocks) {
      const t = b.text.replace(/\n$/, "");
      if (t || b.text) printLine(b.cls, t);
    }
  }
  function updatePrompt() {
    const p = term.pending !== null ? ">" : session.shell.prompt();
    $("termPrompt").textContent = term.search
      ? `(reverse-i-search)\`${term.search.q}': ${term.search.match || (term.search.q ? T("（一致なし）") : "")}`
      : p;
    // an interactive client (psql) names itself in the title; the shell shows user@host
    const { repl } = session.shell;
    // a password is not shown while it is typed
    $("termInput").classList.toggle("secret", !!(repl && repl.hidden));
    if (!term.search) $("termInput").placeholder = promptHint();
    if (term.pending === null && repl)
      $("termTitle").textContent = `${repl.name || "psql"} · ${session.shell.frame.host}`;
    else if (term.pending === null)
      $("termTitle").textContent = p
        .replace(/^\[/, "")
        .replace(/[$#]$/, "")
        .replace(/[:\s].*$/, "");
    $("termOut").scrollTop = $("termOut").scrollHeight; // a long prompt takes a line more on a phone
  }
  /** How many letters fit on a line of the terminal: ls arranges its columns by it. */
  function termColumns() {
    const out = $("termOut");
    const probe = document.createElement("span");
    probe.textContent = "0".repeat(40);
    probe.style.cssText = "position:absolute;visibility:hidden";
    out.appendChild(probe);
    const letter = probe.getBoundingClientRect().width / 40;
    probe.remove();
    const { paddingLeft, paddingRight } = getComputedStyle(out);
    const room = out.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
    return letter && room > 0 ? Math.max(20, Math.floor(room / letter)) : 100;
  }
  /* The field has one line. A command of several lines (from the history, the dictionary, the clipboard) shows its line
   * breaks as ↵; they are breaks again when it runs. */
  const oneLine = (/** @type {string} */ text) => text.replace(/\n/g, "↵");
  const typed = (/** @type {string} */ text) => text.replace(/↵/g, "\n");
  /* Lines from the clipboard are typed one after another, as in a terminal: a command with its here-document in one go.
   * What stands after the last line break waits for Enter, and so does everything after a line that opens the editor. */
  function pasteLines(text) {
    const input = $("termInput");
    const lines = typed(
      input.value.slice(0, input.selectionStart) + text + input.value.slice(input.selectionEnd),
    ).split("\n");
    const last = lines.pop();
    let open = [];
    input.value = "";
    while (lines.length && $("editorModal").hidden) {
      open.push(lines.shift());
      const { shell } = session;
      if (!shell.repl && term.pending === null && shell.unfinished(open.join("\n"))) continue;
      submit(open.join("\n"));
      open = [];
    }
    input.value = oneLine([...open, ...lines, last].join("\n"));
  }
  function submit(line) {
    if (!session) return;
    const shownPrompt = term.pending !== null ? ">" : session.shell.prompt();
    const key = IG.keyName(line); // Ctrl+D, Ctrl+C
    const { repl } = session.shell;
    const words = key ? `^${key.slice(-1)}` : repl && repl.hidden ? "" : esc(line);
    printLine("cmd", "", `<span class="p">${esc(shownPrompt.trimEnd())}</span>${shownPrompt ? " " : ""}${words}`);
    const full = term.pending !== null ? term.pending + "\n" + line : line;
    const before = session.completed;
    session.shell.columns = termColumns();
    const r = session.run(full);
    if (r.res.incomplete) {
      term.pending = full;
      updatePrompt();
      return;
    }
    term.pending = null;
    if (full.trim() && !key && !(repl && repl.question)) term.history.push(full);
    term.idx = term.history.length;
    showAnswer(r, before);
  }
  /** What the shell has done: its output, the objectives that are met now, the editor that it has opened. */
  function showAnswer(r, before) {
    if (r.res.clear) $("termOut").innerHTML = "";
    if (r.res.chunks) printChunks(r.res.chunks);
    else if (r.res.out) printLine(r.res.err ? "err" : "out", r.res.out);
    updatePrompt();
    handleProgress(r.newly, before);
    if (r.res.editor) openEditor(r.res.editor);
    waitForAnswer();
    onTick();
  }
  /** read -t 5, timeout 5 cat: the question on the screen waits only so long. What was typed meanwhile stays. */
  function waitForAnswer() {
    clearTimeout(term.clock);
    const { repl } = session.shell;
    const left = (repl && repl.until ? repl.until : Infinity) - session.world.now();
    if (left === Infinity) return;
    const waiting = session;
    term.clock = setTimeout(
      () => {
        if (session !== waiting) return;
        if (!session.shell.overdue()) return waitForAnswer();
        const shownPrompt = session.shell.prompt();
        if (shownPrompt) printLine("cmd", "", `<span class="p">${esc(shownPrompt.trimEnd())}</span>`);
        const before = session.completed;
        showAnswer(session.timeUp(), before);
      },
      Math.min(Math.max(left, 0) + 1, 2 ** 31 - 1),
    );
  }
  // on a phone the longer text would be cut off beside the prompt
  const promptHint = () => {
    const { repl } = session ? session.shell : { repl: null };
    if (repl && repl.hidden) return T(ONE_COLUMN.matches ? "表示されません" : "入力した文字は表示されません");
    if (repl) return "";
    return T(ONE_COLUMN.matches ? "コマンドを入力" : "コマンドを入力（help で一覧）");
  };
  // Ctrl+R reverse history search
  function searchUpdate() {
    const s = term.search;
    const hist = session ? session.shell.history : [];
    s.match = "";
    for (let i = hist.length - 1; i >= 0; i--)
      if (s.q && hist[i].includes(s.q)) {
        s.match = hist[i];
        break;
      }
    $("termInput").placeholder = T("検索語を入力（Enter で実行 / Esc で編集）");
    updatePrompt();
  }
  function searchEnd(execute) {
    const s = term.search;
    term.search = null;
    $("termInput").placeholder = promptHint();
    updatePrompt();
    if (execute && s && s.match) {
      $("termInput").value = "";
      submit(s.match);
    } else if (s) $("termInput").value = oneLine(s.match || "");
  }
  function handleProgress(newly, wasComplete) {
    let done = false;
    for (const i of newly) {
      if (i === "complete") {
        done = true;
        continue;
      }
      const o = session.m.objectives[i];
      printLine("win", `✔ ${T("目標達成")}: ${o.title}`);
      addEvent(`${T("目標達成")}: ${o.title}`, "GOAL");
      toast(`✔ ${T("目標達成")}: ${o.title}`, true);
    }
    if (newly.length) {
      renderObjectives();
      newly
        .filter((i) => i !== "complete")
        .forEach((i) => {
          const el = $("obj" + i);
          if (el) el.classList.add("flash");
        });
    }
    if (done && !wasComplete) setTimeout(showResult, 900);
  }
  // 巻き戻し: the world as it was before the last command (the session is played again without it)
  function rewindOne() {
    if (!session || !session.canRewind()) {
      toast(T("取り消せるコマンドがありません"));
      return;
    }
    const r = session.rewind();
    if (!r) return;
    session = r.session;
    printLine("sys", T("↶ 巻き戻しました（取り消したコマンド: {cmd}）", { cmd: r.undone }));
    addEvent(T("巻き戻し: {cmd}", { cmd: r.undone }), "WARN");
    renderObjectives();
    updatePrompt();
    waitForAnswer();
    onTick();
    $("termInput").focus();
  }
  function toggleMax(force) {
    const t = $("terminal");
    const on = force === undefined ? !t.classList.contains("max") : force;
    t.classList.toggle("max", on);
    $("termMax").textContent = on ? "⤡" : "⛶";
    $("termMax").title = on ? T("元に戻す (Esc)") : T("ターミナルを最大化");
    $("termOut").scrollTop = $("termOut").scrollHeight;
    $("termInput").focus();
  }
  function insertCommand(cmd) {
    if ($("viewMission").hidden || !session) {
      openRefFor(cmd);
      return;
    }
    const input = $("termInput");
    input.value = oneLine(cmd);
    input.focus();
    input.setSelectionRange(cmd.length, cmd.length);
  }

  /* ------------------------------------------------------------ editor */
  function openEditor(req) {
    editor.req = req;
    const host = req.on || session.world.hosts[req.host || session.shell.host.name];
    editor.path = req.path;
    editor.host = host;
    editor.readonly = !!req.readonly;
    editor.owner = req.owner;
    editor.group = req.group;
    editor.umask = req.umask;
    editor.kind = req.kind === "nano" ? "nano" : "vi";
    // vi shows no empty line after the last line break; both end every file they write with one (saveEditor)
    editor.file = host.vfs.read(req.path) ?? "";
    editor.original = editor.kind === "vi" ? editor.file.replace(/\n$/, "") : editor.file;
    const ta = $("editorText");
    ta.value = editor.original;
    const home = host.home;
    $("editorTitle").textContent =
      (req.path.startsWith(home) ? "~" + req.path.slice(home.length) : req.path) +
      (host.vfs.exists(req.path) ? "" : ` [${T("新規")}]`) +
      (editor.readonly ? ` [${T("読み取り専用")}]` : "");
    editor.vim = editor.kind === "vi" ? new IG.Vim(editor.original) : null;
    editor.cut = "";
    $("editorModal").classList.toggle("nano", editor.kind === "nano");
    $("vimForm").hidden = true;
    $("editorModal").hidden = false;
    ta.focus();
    ta.scrollTop = 0;
    if (editor.vim) vimShow({ msg: T("NORMAL モード: i で入力、Esc で戻る、:wq で保存して終了、u で元に戻す") });
    else {
      setMode("GNU nano");
      ta.setSelectionRange(0, 0);
      gutter();
      $("editorStatus").textContent = T(
        "^O 保存  ^X 終了  ^K 行を切り取り  ^U 貼り付け  ^W 検索  ^_ 行へ移動  ^C 位置  (^ は Ctrl)",
      );
    }
  }
  function setMode(m) {
    $("editorMode").textContent = m;
  }
  function gutter() {
    const n = $("editorText").value.split("\n").length;
    $("editorGutter").textContent = Array.from({ length: n }, (_, i) => i + 1).join("\n");
    $("editorGutter").scrollTop = $("editorText").scrollTop;
    const dirty = $("editorText").value !== editor.original;
    if (editor.kind === "nano") {
      $("editorStatus").textContent =
        (dirty ? "Modified  " : "") +
        T("^O 保存  ^X 終了  ^K 行を切り取り  ^U 貼り付け  ^W 検索  ^_ 行へ移動  ^C 位置  (^ は Ctrl)");
      return;
    }
    $("editorStatus").textContent = dirty
      ? T("● 未保存の変更があります — Esc → :wq で保存して終了 / :q! で破棄")
      : T("Esc → :wq で保存して終了 / :q! で破棄 / Ctrl+S で保存");
  }
  function saveEditor(close) {
    const shown = $("editorText").value;
    const open = editor.kind === "vi" ? shown || editor.file === "\n" : shown && !shown.endsWith("\n");
    const text = open ? `${shown}\n` : shown;
    if (editor.readonly) {
      toast(T("E45: 読み取り専用です。システムファイルは sudo vi <file> で開いてください"));
      return false;
    }
    const { vfs } = editor.host;
    const fresh = vfs.exists(editor.req.path) ? "" : " [New]";
    try {
      session.saveFile(editor.req, text); // kept by the session, so 巻き戻し can save it again
    } catch (e) {
      toast(T("E212: 書き込みできません（ディレクトリが存在しない）"));
      return false;
    }
    editor.original = shown;
    editor.file = text;
    gutter();
    const lines = text.split("\n").length - 1;
    toast(
      editor.kind === "nano"
        ? `Wrote ${lines} line${lines === 1 ? "" : "s"}`
        : `"${IG.VFS.base(editor.path)}"${fresh} ${lines}L, ${new TextEncoder().encode(text).length}B written`,
    );
    const before = session.completed;
    handleProgress(session.evaluate(), before);
    if (close) closeEditor(true);
    return true;
  }
  function closeEditor(force) {
    if (!force && $("editorText").value !== editor.original) {
      toast(T("E37: 変更が保存されていません（:wq で保存 / :q! で破棄）"));
      return;
    }
    $("editorModal").hidden = true;
    $("termInput").focus();
    // the command that has opened it goes on (crontab -e, kubectl edit, the rest of the line)
    const before = session.completed;
    if (session.shell.editing) showAnswer(session.closeEditor(), before);
  }
  function runVim(cmd) {
    const c = cmd.trim().replace(/^:/, "");
    if (c === "w") return saveEditor(false);
    if (c === "wq" || c === "x" || c === "wq!") return saveEditor(true);
    if (c === "q") return closeEditor(false);
    if (c === "q!") {
      $("editorText").value = editor.original;
      return closeEditor(true);
    }
    if (/^\d+$/.test(c) && editor.vim) {
      editor.vim.ex(c);
      return vimShow(null);
    }
    if (/^\d+$/.test(c)) {
      const ta = $("editorText");
      const lines = ta.value.split("\n");
      const pos = lines.slice(0, Number(c) - 1).join("\n").length + (Number(c) > 1 ? 1 : 0);
      ta.focus();
      ta.setSelectionRange(pos, pos);
      return;
    }
    toast(`${T("E492: エディタのコマンドではありません")}: ${c}`);
  }

  /* ------------------------------------------------------------ result / solution */
  /* ------------------------------------------------------------ command dictionary: page and quick search */
  let refPage = null,
    refQuick = null;
  const refHash = (s) =>
    s.sel
      ? `#/ref/${s.sel.kind}/${encodeURIComponent(s.sel.id)}`
      : s.q.trim()
        ? `#/ref?q=${encodeURIComponent(s.q.trim())}`
        : "#/ref";
  function refOpts(modal) {
    return {
      modal,
      toast,
      canInsert: () => !!session && !$("viewMission").hidden,
      insert: (cmd) => {
        if (modal) $("refModal").hidden = true;
        insertCommand(cmd);
      },
      onState: modal
        ? null
        : (st, push) => {
            const h = refHash(st);
            if (location.hash !== h)
              history[push ? "pushState" : "replaceState"](
                { ref: push || (history.state && history.state.ref) },
                "",
                h,
              );
            refTitle(st);
          },
    };
  }
  function refTitle(st) {
    const it = st.sel && (st.sel.kind === "t" ? IG.cmdref.task(st.sel.id) : IG.cmdref.get(st.sel.id));
    document.title = `${it ? (it.q || it.name) + " | " : ""}${T("コマンド辞典")} | CoreLab`;
  }
  function showRef(sel, q) {
    const entering = $("viewRef").hidden;
    stashMission();
    stopMission();
    run = null;
    showView("viewRef");
    setNav("ref");
    renderProfile();
    if (!refPage) refPage = new IG.RefView($("refPage"), refOpts(false));
    const st = { sel };
    if (q !== undefined) Object.assign(st, { q, cat: "" });
    refPage.set(st);
    refTitle(refPage.s);
    if (entering) {
      window.scrollTo(0, 0);
      if (!sel && !ONE_COLUMN.matches) refPage.focus();
    }
  }
  // Ctrl+K, /, ⌕: the page's own box on the dictionary page, the quick search everywhere else
  function openSearch() {
    if (!$("viewRef").hidden && refPage) {
      refPage.focus();
      return;
    }
    openRefQuick();
  }
  function openRefQuick(st) {
    if (!refQuick) refQuick = new IG.RefView($("refModalBody"), refOpts(true));
    $("refModal").hidden = false;
    refQuick.stack = [];
    if (st) refQuick.set(Object.assign({ q: "", cat: "", sel: null }, st));
    else refQuick.render();
    if (refQuick.s.sel) refQuick.detail.focus({ preventScroll: true });
    else refQuick.focus();
  }
  // a command line → its dictionary entry (or a search for it)
  function openRefFor(line) {
    const name = IG.cmdref.resolve(line)[0];
    if (name) openRefQuick({ sel: { kind: "c", id: name } });
    else openRefQuick({ q: line });
  }
  function cmdChips(ref) {
    const names = IG.cmdref.cmdsForDrill(ref).slice(0, 14);
    return names.length
      ? `<p class="unit-cmds"><span>${T("出てくるコマンド")}</span>${names.map((n) => `<code data-ref-cmd="${esc(n)}" title="${T("コマンド辞典で見る")}">${esc(n)}</code>`).join("")}</p>`
      : "";
  }

  function showResult() {
    const m = session.m,
      r = session.result;
    if (!r) return;
    // a mission written in the editor earns nothing and is not in the history (it can be deleted)
    const rec = session.gaveUp || m.custom ? { gain: 0, newBadges: [], rankUp: null } : progress.record(m, r);
    if (!m.custom) progress.addHistory(session);
    progress.save();
    showCompare(session);
    if (sync.code) syncQuietly();
    $("resultTitle").textContent = T(
      session.gaveUp ? "復旧完了（解答参照）" : ["", "復旧完了！", "ナイス対応！", "完璧な障害対応！"][r.stars],
    );
    $("resultStars").innerHTML = Array.from(
      { length: 3 },
      (_, i) => `<span class="${i < r.stars ? "" : "empty"}" style="animation-delay:${0.15 + i * 0.18}s">★</span>`,
    ).join("");
    $("rTime").innerHTML = `${fmtTime(r.time)} <small>${esc(T("目標時間 {time}", { time: fmtTime(m.par) }))}</small>`;
    $("rHints").textContent = T("{n} 回", { n: r.hints });
    $("rXp").textContent = session.gaveUp ? "0" : `+${rec.gain}`;
    const extra = [];
    if (session.gaveUp) extra.push(T("解答を見たため XP は獲得できません。もう一度挑戦してみましょう！"));
    else if (m.custom) extra.push(T("自作ミッションでは XP は増えません"));
    else if (!rec.gain && progress.stars(m.id) >= r.stars) extra.push(T("ベスト記録以下のため追加 XP はありません"));
    if (rec.rankUp) extra.push(`🎉 ${T("ランクアップ！「{rank}」になりました", { rank: esc(rec.rankUp.name) })}`);
    for (const b of rec.newBadges)
      extra.push(`<span class="badge-earned">${T("バッジ獲得")}: ${esc(IG.badges[b].name)}</span>`);
    $("rExtra").innerHTML = extra.join("<br>");
    $("rPoints").innerHTML = m.debrief.points.map((p) => `<li>${inlineCode(p, true)}</li>`).join("");
    $("rCommands").innerHTML = m.debrief.commands
      .map(
        ([c, d]) =>
          `<tr><td><code data-ref-cmd="${esc(c)}" title="${T("コマンド辞典で詳しく見る")}">${esc(c)}</code></td><td>${esc(d)}</td></tr>`,
      )
      .join("");
    // What the player typed beside the reference solution; the lines that cleared an objective are marked
    const mine = session.lines.slice(-200),
      skipped = session.lines.length - mine.length,
      model = session.solution();
    const hit = new Map(session.doneLine.map((n, i) => [n - 1, i]));
    $("rStepsSum").textContent = T("あなたの手順（{n} 行）と模範解答（{m} 行）", {
      n: session.lines.length,
      m: model.length,
    });
    $("rMine").start = skipped + 1;
    $("rMine").innerHTML = mine
      .map((c, k) => {
        const o = hit.get(k + skipped);
        return `<li${o === undefined ? "" : ` class="hit" title="${esc(T("目標達成"))}: ${esc(m.objectives[o].title)}"`}><code>${esc(c)}</code>${o === undefined ? "" : ` <span class="ok" aria-label="${esc(T("目標達成"))}">✓</span>`}</li>`;
      })
      .join("");
    $("rModel").innerHTML = model.map((c) => `<li><code>${esc(c)}</code></li>`).join("");
    $("rSteps").open = false;
    $("rSteps").hidden = !model.length;
    $("rReport").hidden = false;
    reportForm.show(session);
    const list = IG.missionsOf(m.track);
    const nx = m.custom ? null : list[list.indexOf(m) + 1] || nextMission();
    $("rNext").textContent = nx
      ? `${T("次へ")}: ${nx.title} →`
      : m.custom
        ? `${T("自作ミッションへ")} →`
        : `${T("ミッション一覧へ")} →`;
    const ring = duty.cleared(session); // on a shift, the next incident
    if (ring) $("rNext").textContent = ring.label;
    $("rNext").onclick = () => {
      $("resultModal").hidden = true;
      if (ring) return ring.go();
      location.hash = nx ? `#/play/${nx.id}` : m.custom ? "#/make" : "#/";
      if (nx && location.hash === `#/play/${nx.id}`) openMission(nx.id);
    };
    $("rRetry").onclick = () => {
      $("resultModal").hidden = true;
      stash = null;
      openMission(m.id, true);
    };
    $("rStay").onclick = () => {
      $("resultModal").hidden = true;
      $("termInput").focus();
    };
    renderProfile();
    // the last objective's toast would sit on the result's buttons
    clearTimeout(toastTimer);
    $("toast").classList.remove("show");
    $("resultModal").hidden = false;
    // read from its top: the focus on the button at the end took a phone past the stars and the time
    $("rNext").focus({ preventScroll: true });
    $("resultModal").firstElementChild.scrollTop = 0;
  }
  function showSolution() {
    if (!session || session.m.sandbox) return;
    if (!session.completed) {
      session.giveUp();
      onTick();
    }
    $("solList").innerHTML = session
      .solution()
      .map(
        (c) =>
          `<li><div><code>${esc(c)}</code><button class="btn ghost small" data-insert="${esc(c)}">${T("入力")}</button></div></li>`,
      )
      .join("");
    $("solutionModal").hidden = false;
  }
  function closeAllModals() {
    document.querySelectorAll(".modal-backdrop").forEach((/** @type {HTMLElement} */ m) => {
      m.hidden = true;
    });
  }

  /* ------------------------------------------------------------ own missions (#/make, js/ui/make.js) */
  function showMake(what) {
    stashMission();
    stopMission();
    run = null;
    showView("viewMake");
    setNav("make");
    renderProfile();
    window.scrollTo(0, 0);
    document.title = `${T("ミッションを作る")} | CoreLab`;
    makeUI =
      makeUI ||
      IG.MakeUI({
        store: customStore,
        esc,
        T,
        toast,
        root: $("makeBody"),
        onChange: () => sync.code && syncQuietly(),
      });
    what(makeUI);
  }

  /* ------------------------------------------------------------ sync between devices (js/game/cloud.js) */
  const syncError = (e) =>
    T(
      e.kind === "missing"
        ? "この同期コードは見つかりません（90 日使わないと消えます）。"
        : e.kind === "format"
          ? "同期コードの形が違います（英数字 12 文字）。"
          : e.kind === "full"
            ? "いまは新しい同期コードを作れません。時間をおいて試してください。"
            : "同期できませんでした。このページの置き場所では同期を使えないか、つながっていません。",
    );
  let syncing = null;
  function syncQuietly() {
    if (syncing) return syncing;
    syncing = sync
      .now()
      .then(() => renderProfile())
      .catch(() => null)
      .finally(() => (syncing = null));
    return syncing;
  }
  function renderSync(msg) {
    const code = sync.code;
    $("syncOn").hidden = !code;
    $("syncOff").hidden = !!code;
    $("syncCode").textContent = code ? IG.cloud.show(code) : "";
    $("syncMsg").textContent = msg || "";
  }
  function openSync() {
    renderSync("");
    $("syncModal").hidden = false;
  }
  async function syncDo(job, done) {
    $("syncMsg").textContent = T("同期しています…");
    try {
      const r = await job();
      renderSync(done(r));
      renderProfile();
      if (!$("viewHome").hidden) showHome();
    } catch (e) {
      renderSync(syncError(e));
    }
  }
  $("openSync").onclick = openSync;
  $("syncNew").onclick = () =>
    syncDo(
      () => sync.create(),
      () => T("同期コードを作りました。ほかの端末の「端末間で同期」でこのコードを入れてください。"),
    );
  $("syncJoinForm").onsubmit = (/** @type {SubmitEvent} */ e) => {
    e.preventDefault();
    syncDo(
      () => sync.join($("syncJoin").value),
      (r) => T("同期しました（自作ミッション {n} 個を取り込みました）", { n: r ? r.added : 0 }),
    );
  };
  $("syncNow").onclick = () =>
    syncDo(
      () => sync.now(),
      (r) => T("同期しました（自作ミッション {n} 個を取り込みました）", { n: r ? r.added : 0 }),
    );
  $("syncDrop").onclick = () =>
    syncDo(
      () => sync.drop(),
      () => T("この端末の同期をやめ、同期コードを消しました。進捗はこの端末に残っています。"),
    );
  // a device with a code picks up what the other devices did since the last visit
  if (sync.code) setTimeout(syncQuietly, 1500);

  /* ------------------------------------------------------------ others' solutions (result screen) */
  function showCompare(s) {
    const box = $("rCompare");
    box.hidden = true;
    if (s.m.custom || s.m.sandbox) return;
    const send = IG.cloud.comparing(storage);
    $("rCompareSend").checked = send;
    const shown = s;
    IG.cloud
      .runs(s, send)
      .then((d) => {
        if (shown !== session || !d || !(d.n > 0)) return;
        const pct = (v) => `${Math.round(v)}%`;
        const cmds = (d.commands || [])
          .slice(0, 8)
          .map(
            ([c, p]) =>
              `<li><code>${esc(c)}</code><span class="bar" style="--w:${Math.max(2, Math.min(100, Number(p) || 0))}%"></span><small>${pct(p)}</small></li>`,
          )
          .join("");
        const top = (d.routes || [])[0];
        $("rCompareBody").innerHTML = `
          <p>${T("{n} 回のクリア: コマンドは中央値 {m} 行（あなたは {mine} 行）、時間は中央値 {t}", {
            n: d.n,
            m: d.lines.median,
            mine: s.lines.length,
            t: fmtTime(d.seconds.median),
          })}</p>
          ${cmds ? `<h4>${T("よく使われたコマンド（使った人の割合）")}</h4><ul class="cmp-cmds">${cmds}</ul>` : ""}
          ${top && top.route.length ? `<h4>${T("いちばん多い手順（{n} 回）", { n: top.n })}</h4><p class="cmp-route">${top.route.map((c) => `<code>${esc(c)}</code>`).join(" → ")}</p>` : ""}`;
        box.hidden = false;
      })
      .catch(() => null);
  }
  $("rCompareSend").onchange = () => IG.cloud.setComparing(storage, $("rCompareSend").checked);

  /* ------------------------------------------------------------ release notes (#/changes) */
  //: PR 番号のリンク先
  const REPOSITORY = "https://github.com/AlstRafe/infra-game";
  let changesRead = null; // the promise of changes.json, read once per visit
  function showChanges() {
    stashMission();
    stopMission();
    run = null;
    showView("viewChanges");
    setNav("");
    renderProfile();
    window.scrollTo(0, 0);
    const C = IG.changes;
    const lang = IG.i18n.lang;
    document.title = `${C.TITLE[lang]} | CoreLab`;
    $("changesPortal").hidden = !IN_LIST;
    const body = $("changesBody");
    changesRead =
      changesRead ||
      fetch("./changes.json", { cache: "no-cache" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .catch(() => null);
    changesRead.then((data) => {
      if ($("viewChanges").hidden) return;
      if (!data) {
        changesRead = null; // try again next time
        body.innerHTML = `<p class="empty">${esc(T("リリースノートを読み込めませんでした。"))}</p>`;
        return;
      }
      const days = C.byDay(C.lines(data));
      body.innerHTML = days.length
        ? days
            .map(
              ([day, found]) =>
                `<section class="note-day" id="d${day}"><h2><time datetime="${day}">${esc(C.fullDay(lang, day))}</time></h2><ul>` +
                found
                  .map(
                    (line) =>
                      `<li class="note-line"><span class="note-kind note-${line.kind}">${esc(C.KIND_NAMES[line.kind][lang])}</span>` +
                      `<p>${inlineCode(line.texts[lang] || line.texts.ja, true)}</p>` +
                      (line.pr.length
                        ? `<span class="note-prs">${line.pr.map((n) => `<a href="${REPOSITORY}/pull/${n}" target="_blank" rel="noopener">#${n}</a>`).join("")}</span>`
                        : "") +
                      "</li>",
                  )
                  .join("") +
                "</ul></section>",
            )
            .join("")
        : `<p class="empty">${esc(T("まだ何も載っていません。"))}</p>`;
      IG.wrap.fix(body);
    });
  }

  /* ------------------------------------------------------------ the skills check (#/survey) */
  // js/survey/survey.js is shared by every site of the list (its origin: home-page homepage/survey/); the questions
  // are js/survey/survey-data.js. Fetched when the screen is first opened. Answers stay in localStorage "survey".
  let surveyLoad = null;
  function surveyParts() {
    if (!surveyLoad) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = "./css/survey.css";
      document.head.appendChild(css);
      surveyLoad = loadScripts(["./js/survey/survey.js", "./js/survey/survey-data.js"]).catch((e) => {
        surveyLoad = null; // tried again the next time the screen is opened
        css.remove();
        throw e;
      });
    }
    return surveyLoad;
  }
  /** What this browser's progress says, beside the answers ([ja, ko, en-GB, zh-TW]). */
  function surveyFacts() {
    const names = ["ja", "ko", "en-GB", "zh-TW"];
    const all = IG.tracks.flatMap((t) => IG.missionsOf(t.id));
    const done = all.filter((m) => progress.cleared(m.id)).length;
    if (!done) return [];
    const facts = [
      [
        `ミッションは ${all.length} 本のうち ${done} 本をクリアしています。`,
        `미션 ${all.length}개 가운데 ${done}개를 클리어했습니다.`,
        `You have cleared ${done} of ${all.length} missions.`,
        `${all.length} 個任務中已完成 ${done} 個。`,
      ],
    ];
    const untouched = IG.tracks.filter((t) => {
      const list = IG.missionsOf(t.id);
      return list.length && !list.some((m) => progress.cleared(m.id));
    });
    if (untouched.length) {
      const name = untouched.map((t) => t.name).join(names[2] === IG.i18n.lang ? ", " : "、");
      facts.push([
        `まだ手をつけていないトラック: ${name}`,
        `아직 시작하지 않은 트랙: ${name}`,
        `Tracks you haven't started: ${name}`,
        `還沒開始的路線：${name}`,
      ]);
    }
    return facts;
  }
  /** What the missions and drills say about each area of the skills check, beside its answers: {area: {n, note}}. */
  function surveyMeasured() {
    const areas = { linux: ["basics"], docker: ["docker", "harbor"], k8s: ["k8s", "ocp"], cloud: ["aws"] };
    const out = {};
    for (const [axis, tracks] of Object.entries(areas)) {
      const list = tracks.flatMap((t) => IG.missionsOf(t));
      const kept = list.map((m) => progress.data.missions[m.id]).filter(Boolean);
      if (!kept.length) continue;
      const stars = kept.reduce((n, r) => n + (r.stars || 0), 0);
      out[axis] = {
        n: (stars / (list.length * 3)) * 100,
        note: [
          `ミッションは ${list.length} 本のうち ${kept.length} 本を解き、★は ${stars} 個。`,
          `미션 ${list.length}개 중 ${kept.length}개를 풀어 ★ ${stars}개.`,
          `${kept.length} of ${list.length} missions solved, ${stars} stars.`,
          `${list.length} 個任務解了 ${kept.length} 個，共 ${stars} 顆★。`,
        ],
      };
    }
    return out;
  }
  /** A task of the seven-day plan is done once its mission (or a shift) was finished after the plan was made. */
  function surveyDone(task, since) {
    const last =
      task.id === "shift"
        ? Math.max(0, ...Object.values(progress.data.shifts || {}).map((s) => s.last || 0))
        : (progress.data.missions[task.id] || {}).last || 0;
    return last >= since;
  }
  function showSurvey() {
    stashMission();
    stopMission();
    run = null;
    showView("viewSurvey");
    setNav("");
    renderProfile();
    window.scrollTo(0, 0);
    document.title = `${T("インフラ業務の力だめし")} | CoreLab`;
    const box = $("surveyBody");
    surveyParts()
      .then(() => {
        if ($("viewSurvey").hidden) return;
        window.Survey.mount(box, window.SURVEY, {
          base: location.pathname.replace(/[^/]*$/, ""), // the summary on the site list links back here
          home: IN_LIST ? "../survey" : "",
          facts: surveyFacts,
          measured: surveyMeasured,
          done: surveyDone,
        });
      })
      .catch(() => toast(T("読み込めませんでした。ページを再読み込みしてください。")));
  }

  /* ------------------------------------------------------------ the terminal's scripts, after the first screen */
  /** Adds the scripts to the page and waits until all have run, in the order given. */
  function loadScripts(list) {
    return Promise.all(
      list.map(
        (src) =>
          new Promise((done, fail) => {
            const s = document.createElement("script");
            s.src = src;
            s.async = false; // run in the written order, as deferred scripts do
            s.onload = done;
            s.onerror = () => fail(new Error(src));
            document.head.appendChild(s);
          }),
      ),
    );
  }
  // js/sim and js/cmd (over half of the code; <template id="later"> in index.html, one bundle on the server)
  // load after the first screen is up, in their order; a screen that runs commands waits for them.
  let laterLoad = null;
  function later() {
    if (IG.Shell) return Promise.resolve();
    if (!laterLoad) {
      const list = $("later") ? [...$("later").content.querySelectorAll("script[src]")] : [];
      laterLoad = loadScripts(list.map((tag) => tag.getAttribute("src"))).catch((e) => {
        laterLoad = null; // tried again on the next screen that needs them
        throw e;
      });
    }
    return laterLoad;
  }
  /** Shows a screen that needs the terminal's scripts: at once when they are in, else when they are (if the
   * address is still the same), or a note to reload when they could not be fetched. */
  function withTerminal(show) {
    if (IG.Shell) return show();
    const hash = location.hash;
    document.body.classList.add("loading");
    later()
      .then(() => {
        if (location.hash === hash) show();
      })
      .catch(() => toast(T("読み込めませんでした。ページを再読み込みしてください。")))
      .finally(() => document.body.classList.remove("loading"));
  }

  /* ------------------------------------------------------------ events */
  function route() {
    const h = location.hash;
    let m;
    // A dialog belongs to the screen it was opened on (the browser's Back after a mission left its result on top)
    closeAllModals();
    // a hand-typed or cut-off address (#/ref?q=%E0) is read as written instead of stopping the page
    const decode = (s) => {
      try {
        return decodeURIComponent(s);
      } catch (e) {
        return s;
      }
    };
    if ((m = h.match(/^#\/ref(?:\/([ct])\/([^?]*))?(?:\?q=(.*))?$/))) {
      const sel = m[1] ? { kind: m[1], id: decode(m[2]) } : null;
      const q = m[3] !== undefined ? decode(m[3]) : m[1] ? undefined : "";
      return withTerminal(() => showRef(sel, q)); // man pages (js/cmd) fill in each command's options
    }
    if ((m = h.match(/^#\/play\/([\w-]+)/))) {
      const id = m[1];
      return withTerminal(() => openMission(id));
    }
    if ((m = h.match(/^#\/drill\/([\w-]+)\/([\w.-]+)/))) {
      const [topic, unit] = [m[1], urlToRef(m[2])];
      return withTerminal(() => startDrill(topic, unit));
    }
    if ((m = h.match(/^#\/exam\/([\w.-]+?)(\/timed)?$/))) {
      const [id, timed] = [m[1], !!m[2]];
      return withTerminal(() => startExam(id, timed));
    }
    if (h === "#/today") return showToday();
    if (h === "#/daily") return withTerminal(() => startPractice(IG.dailyRun(), "#/today"));
    if (h === "#/review") return withTerminal(() => startPractice(IG.srsRun(progress), "#/today"));
    if ((m = h.match(/^#\/roadmap\/([\w.-]+)$/))) return showRoadmap(m[1]);
    if ((m = h.match(/^#\/search(?:\?q=(.*))?$/))) return showSearch(m[1] ? decode(m[1]) : "");
    if ((m = h.match(/^#\/q\/(.+)$/))) {
      const id = decode(m[1]);
      return withTerminal(() => startOneQuestion(id));
    }
    if ((m = h.match(/^#\/learn(?:\/([\w-]+))?/))) return showLearn(m[1]);
    if (h === "#/changes") return showChanges();
    if (h === "#/survey") return showSurvey();
    if (h === "#/shift") return showShift();
    if ((m = h.match(/^#\/make(?:\/([\w-]+))?$/)))
      return showMake(m[1] ? (mk) => mk.showEdit(m[1]) : (mk) => mk.showList());
    if ((m = h.match(/^#\/share\/(.+)$/))) {
      const data = m[1];
      return showMake((mk) => mk.showShare(data));
    }
    showHome();
  }
  window.addEventListener("hashchange", route);

  document.addEventListener("click", (/** @type {MouseEvent & {target: HTMLElement}} */ e) => {
    /** @type {(sel: string) => HTMLButtonElement | null} the nearest element (a button, a link...) clicked inside */
    const up = (sel) => e.target.closest(sel);
    const hint = up("[data-hint]");
    if (hint && session) {
      const i = Number(hint.dataset.hint);
      const h = session.hint(i);
      if (h) {
        addEvent(`${T("ヒント使用")}: ${session.m.objectives[i].title}`, "WARN");
        renderObjectives();
        onTick();
      }
      return;
    }
    const ans = up("[data-answer]");
    if (ans && session) {
      const i = Number(ans.dataset.answer);
      if (session.showAnswer(i)) {
        addEvent(`${T("答えを表示")}: ${session.m.objectives[i].title}`, "WARN");
        renderObjectives();
        onTick();
      }
      return;
    }
    const cmd = up("[data-cmd]");
    if (cmd) {
      insertCommand(cmd.dataset.cmd);
      return;
    }
    const rc = up("[data-ref-cmd]");
    if (rc) {
      openRefFor(rc.dataset.refCmd);
      return;
    }
    if (up("[data-open-ref]")) {
      openRefQuick();
      return;
    }
    const ins = up("[data-insert]");
    if (ins) {
      $("solutionModal").hidden = true;
      insertCommand(ins.dataset.insert);
      return;
    }
    const close = up("[data-close]");
    if (close) {
      /** @type {HTMLElement} */ (close.closest(".modal-backdrop")).hidden = true;
      return;
    }
    if (e.target.classList.contains("modal-backdrop") && e.target.id !== "editorModal" && e.target.id !== "resultModal")
      e.target.hidden = true;
  });
  // drill / mock exam: choices, typed answers, next question
  $("drillMain").addEventListener("click", (e) => {
    const c = e.target.closest("[data-choice]");
    if (c && !c.disabled) {
      answerCurrent(Number(c.dataset.choice));
      return;
    }
    if (e.target.closest("#nextQ")) advance();
  });
  $("drillMain").addEventListener("submit", (e) => {
    if (!e.target.closest("#typedForm")) return;
    e.preventDefault();
    const input = $("typedInput");
    if (!input || input.disabled) return;
    if (!input.value.trim()) {
      toast(T("コマンドを入力してください"));
      input.focus();
      return;
    }
    answerCurrent(input.value);
  });
  document.addEventListener("keydown", (/** @type {KeyboardEvent & {target: HTMLElement}} */ e) => {
    if ($("viewDrill").hidden || !run) return;
    if (e.target.id === "typedInput") return;
    const it = run.current;
    if (run.answers[run.pos]) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        advance();
      }
      return;
    }
    if (it && it.q.c && /^[1-9a-dA-D]$/.test(e.key)) {
      const i = /[1-9]/.test(e.key) ? Number(e.key) - 1 : e.key.toLowerCase().charCodeAt(0) - 97;
      if (i >= 0 && i < it.order.length) {
        e.preventDefault();
        answerCurrent(i);
      }
    }
  });
  $("howtoBtn").onclick = $("howtoTop").onclick = () => {
    $("howtoModal").hidden = false;
  };
  $("searchBtn").onclick = openSearch;
  $("mRef").onclick = () => openRefQuick();
  // phones: the terminal sits under the briefing; bring it up with the input ready
  $("mToTerm").onclick = () => {
    $("terminal").scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
    $("termInput").focus({ preventScroll: true });
  };
  /* A phone's keyboard covers half of the screen: while a command is typed the terminal is as tall as what is left, so
     the goal, the last lines and the prompt are seen together (in one column only). */
  const seen = window.visualViewport;
  if (seen && matchMedia("(pointer: coarse)").matches) {
    /* <html data-keyboard> while the screen's keyboard is up (css/app.css puts the tab bar and the terminal's head
       aside). The cursor in a field alone is not that: in a narrow window on a PC, and on a phone whose keyboard was
       closed again, the buttons would be gone. */
    let whole = 0;
    let wide = 0;
    const keyboard = () => {
      if (innerWidth !== wide) whole = 0; // turned
      wide = innerWidth;
      whole = Math.max(whole, innerHeight, seen.height);
      const up = !!document.activeElement?.matches("input, textarea") && whole - seen.height > 120 && seen.scale < 1.01;
      document.documentElement.toggleAttribute("data-keyboard", up);
    };
    keyboard();
    seen.addEventListener("resize", keyboard);
    document.addEventListener("focusin", keyboard);
    document.addEventListener("focusout", () => document.documentElement.removeAttribute("data-keyboard"));
    const fitTerminal = () => {
      const box = $("terminal"),
        typing = document.activeElement === $("termInput") && ONE_COLUMN.matches;
      if (typing && seen.scale > 1.01) return; // zoomed in by hand: the numbers mean something else
      // --zoom: the text size of the site list's settings
      box.style.height = typing ? `calc(${Math.floor(seen.height)}px / var(--zoom, 1))` : "";
      if (!typing) return;
      if (!box.classList.contains("max")) box.scrollIntoView({ block: "start" });
      $("termOut").scrollTop = $("termOut").scrollHeight;
    };
    seen.addEventListener("resize", fitTerminal);
    $("termInput").addEventListener("blur", fitTerminal);
  }
  document.addEventListener("keydown", (/** @type {KeyboardEvent & {target: HTMLElement}} */ e) => {
    if (!$("editorModal").hidden) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      openSearch();
      return;
    }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if (
      e.key === "/" &&
      !typing &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      ![.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".modal-backdrop"))].some((x) => !x.hidden)
    ) {
      e.preventDefault();
      openSearch();
    }
  });
  // The language: the text written in index.html, and the menu (a choice reloads the page with ?lang=, keeping the screen)
  IG.i18n.page(document.body);
  IG.wrap.start(); // natural line breaks in Japanese and Chinese, from here on (js/ui/wrap.js)
  IG.wrap.put($("langMenu"), IG.i18n.menu());
  $("langMenu").addEventListener("click", (e) => {
    const a = e.target.closest("a[hreflang]");
    if (a) a.href = `?lang=${a.hreflang}${location.hash}`;
  });
  // Closed by a click elsewhere or Escape (back on its button), as on every site of the list
  document.addEventListener("click", (/** @type {MouseEvent & {target: HTMLElement}} */ e) => {
    if (!e.target.closest("#langMenu")) $("langMenu").open = false;
  });
  $("langMenu").addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !$("langMenu").open) return;
    $("langMenu").open = false;
    $("langMenu").querySelector("summary").focus();
  });
  IG.theme.button($("themeBtn"));
  /* The top bar stays on one line in every language and text size, with the buttons the site list adds to it: what a
     visitor needs least goes first (css: .fit1 to .fit8) until the places fit. */
  const topbar = /** @type {HTMLElement} */ (document.querySelector(".topbar"));
  const topnav = /** @type {HTMLElement} */ (document.querySelector(".topnav"));
  function fitBar() {
    const root = document.documentElement.classList;
    const phone = getComputedStyle(topnav).position === "fixed"; // the places are tabs at the bottom
    const over = () =>
      topbar.scrollWidth > topbar.clientWidth + 1 || (!phone && topnav.scrollWidth > topnav.clientWidth + 1);
    // The search over every site, a button of the site list: it comes after this script or before it, and hides itself
    // when the bar is full. It counts here, so the bar makes room for it first.
    const find = /** @type {HTMLElement | null} */ (topbar.querySelector(".common-find"));
    if (find) find.hidden = false;
    for (let n = 1; n <= 8; n++) root.remove(`fit${n}`);
    for (const n of phone ? [8, 6] : [1, 2, 3, 4, 5, 6, 7, 8]) {
      if (!over()) break;
      root.add(`fit${n}`);
    }
    if (find) find.hidden = over();
  }
  const barSize = new ResizeObserver(() => requestAnimationFrame(fitBar));
  barSize.observe(topbar);
  barSize.observe(topnav);
  new MutationObserver(fitBar).observe(topbar, { childList: true });
  $("homeHowto").onclick = () => {
    $("howtoModal").hidden = false;
  };
  // "全ミッション" beside the queue: down the same page (the hash is the screen's address, not a place in it)
  document.addEventListener("click", (/** @type {MouseEvent & {target: HTMLElement}} */ e) => {
    const a = /** @type {HTMLElement} */ (e.target.closest("[data-jump]"));
    if (!a) return;
    e.preventDefault();
    $(a.dataset.jump).scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  });
  // On-screen keys for touch screens: they act as the key would in the input (Tab completes, ↑ recalls…),
  // and keep the keyboard open (mousedown would move the focus off the input).
  $("termKeys").addEventListener("mousedown", (e) => e.preventDefault());
  $("termGoal").addEventListener("mousedown", (e) => e.target.closest("button, code") && e.preventDefault());
  $("termKeys").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const input = $("termInput");
    input.focus({ preventScroll: true });
    if (b.dataset.text) {
      input.setRangeText(b.dataset.text, input.selectionStart, input.selectionEnd, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: b.dataset.key,
          ctrlKey: "ctrl" in b.dataset,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  });
  // Backup of the progress: a JSON file to keep or to read on another device (merged, nothing lost)
  $("exportProgress").onclick = () => {
    const blob = new Blob([progress.export()], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `corelab-progress-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(T("進捗を書き出しました（{file}）", { file: a.download }), true);
  };
  $("exportReports").onclick = () => download(reports.markdown(), "corelab-reports.md", "text/markdown");
  function download(text, name, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  $("exportHistory").onclick = () => {
    if (!(progress.data.history || []).length) {
      toast(T("まだ履歴がありません。ミッションをクリアすると、打ったコマンドがここに残ります。"));
      return;
    }
    const name = `corelab-history-${new Date().toISOString().slice(0, 10)}.md`;
    download(IG.historyMarkdown(progress), name, "text/markdown");
    toast(T("コマンド履歴を書き出しました（{file}）", { file: name }), true);
  };
  $("rSave").onclick = () => {
    const h = (progress.data.history || [])[0];
    if (!h) return;
    download(IG.historyScript(h), `corelab-${h.id}.sh`, "text/x-shellscript");
  };
  $("importProgress").onclick = () => $("importFile").click();
  $("importFile").onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const r = file.size > 2e6 ? { error: "format" } : progress.import(await file.text());
    if (r.error) {
      toast(T("読み込めませんでした。CoreLab で書き出した進捗ファイルを選んでください。"));
      return;
    }
    showHome();
    toast(T("進捗を読み込みました（クリア {n} 本 · {xp} XP）", { n: r.cleared, xp: r.xp }), true);
  };
  $("resetProgress").onclick = () => {
    if (confirm(T("すべての進捗（XP・★・バッジ）をリセットします。よろしいですか？"))) {
      progress.reset();
      showHome();
      toast(T("進捗をリセットしました"));
    }
  };
  $("resetMission").onclick = () => {
    if (session) {
      openMission(session.m.id, true);
      toast(T("環境を初期状態に戻しました"));
    }
  };
  $("showSolution").onclick = showSolution;
  $("termClear").onclick = () => {
    $("termOut").innerHTML = "";
    $("termInput").focus();
  };
  $("termMax").onclick = () => toggleMax();
  document
    .querySelectorAll(".dc-views button")
    .forEach((/** @type {HTMLElement} */ b) => b.addEventListener("click", () => setDcView(b.dataset.view)));
  $("dcGrow").onclick = () => {
    const p = document.querySelector(".dc-panel");
    const on = !p.classList.contains("grow");
    p.classList.toggle("grow", on);
    $("dcGrow").setAttribute("aria-pressed", String(on));
    $("dcGrow").title = on ? T("元の大きさに戻す") : T("表示を大きく");
    $("dcGrow").textContent = on ? "⤡" : "⤢";
    mapSvg = "";
    requestAnimationFrame(() => {
      if (dcView === "racks" && missionView) missionView.resize();
      else if (dcView === "map" && session) drawMap();
    });
  };
  $("netMap").addEventListener("click", (e) => {
    const n = /** @type {HTMLElement} */ (e.target).closest('[data-id="prometheus"]');
    if (n) setDcView("monitor");
  });
  // Up to 1280px the events and the cheat sheet sit folded under the briefing (the objectives keep the room):
  // a tab opens them, the open tab folds them again
  const side = document.querySelector(".side");
  side.classList.add("folded");
  document.querySelectorAll(".tabs button").forEach((/** @type {HTMLElement} */ b) =>
    b.addEventListener("click", () => {
      const again = b.getAttribute("aria-selected") === "true";
      side.classList.toggle("folded", again && !side.classList.contains("folded"));
      document.querySelectorAll(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
      $("tabEvents").hidden = b.dataset.tab !== "events";
      $("tabCheat").hidden = b.dataset.tab !== "cheat";
    }),
  );
  $("termOut").addEventListener("mouseup", () => {
    if (!String(window.getSelection())) $("termInput").focus();
  });
  $("termForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("termInput").value;
    $("termInput").value = "";
    submit(typed(v));
  });
  $("termInput").addEventListener("paste", (e) => {
    const text = (e.clipboardData ? e.clipboardData.getData("text/plain") : "")
      .replace(/\r\n?/g, "\n")
      .replace(/\u00a0/g, " ");
    if (!session || term.search || !text.includes("\n")) return; // one line: the browser puts it in
    e.preventDefault();
    pasteLines(text);
  });
  $("termInput").addEventListener("input", (e) => {
    if (term.search) {
      term.search.q = e.target.value;
      searchUpdate();
    }
  });
  /** A key that belongs to the input method: while a Japanese, Korean or Chinese word is being written, Enter, Tab and the
   * arrows choose among its candidates and are not for the page. Safari has ended the word by then and tells it by the
   * number alone. */
  const composing = (/** @type {KeyboardEvent} */ e) => e.isComposing || e.keyCode === 229;
  $("termInput").addEventListener("keydown", (e) => {
    if (composing(e)) return;
    const input = e.target;
    if (term.search) {
      const s = term.search;
      if (e.key === "Enter") {
        e.preventDefault();
        searchEnd(true);
        return;
      }
      if (
        e.key === "Escape" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "Tab" ||
        (e.ctrlKey && /^[cg]$/i.test(e.key))
      ) {
        e.preventDefault();
        searchEnd(false);
        return;
      }
      if (e.ctrlKey && /^r$/i.test(e.key)) {
        e.preventDefault();
        const hist = session.shell.history;
        const from = s.match ? hist.lastIndexOf(s.match) - 1 : hist.length - 1;
        for (let i = from; i >= 0; i--)
          if (hist[i].includes(s.q) && hist[i] !== s.match) {
            s.match = hist[i];
            break;
          }
        updatePrompt();
        return;
      }
      return;
    }
    if (e.ctrlKey && /^r$/i.test(e.key)) {
      e.preventDefault();
      if (session) {
        term.search = { q: "", match: "" };
        input.value = "";
        searchUpdate();
      }
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      if (!session) return;
      const before = typed(input.value);
      const r = session.shell.complete(before);
      input.value = oneLine(r.line);
      if (r.options.length > 1 && (r.line === before || term.lastTab === before)) {
        printLine("cmd", "", `<span class="p">${esc(session.shell.prompt())}</span> ${esc(before)}`);
        printLine("opts", r.options.join("    "));
      }
      term.lastTab = r.line;
      return;
    }
    term.lastTab = "";
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (term.idx > 0) {
        term.idx--;
        input.value = oneLine(term.history[term.idx]);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (term.idx < term.history.length - 1) {
        term.idx++;
        input.value = oneLine(term.history[term.idx]);
      } else {
        term.idx = term.history.length;
        input.value = "";
      }
      return;
    }
    if (e.ctrlKey && (e.key === "l" || e.key === "L")) {
      e.preventDefault();
      $("termOut").innerHTML = "";
      return;
    }
    if (e.ctrlKey && !e.shiftKey && /^d$/i.test(e.key)) {
      e.preventDefault(); // the end of the input; with letters on the line nothing, as in a shell
      if (session && !input.value) submit("\x04");
      return;
    }
    if (e.ctrlKey && (e.key === "c" || e.key === "C") && input.selectionStart === input.selectionEnd) {
      e.preventDefault();
      if (session && session.shell.repl) {
        input.value = "";
        submit("\x03");
        return;
      }
      printLine(
        "cmd",
        "",
        `<span class="p">${esc(term.pending !== null ? ">" : session.shell.prompt())}</span> ${esc(input.value)}^C`,
      );
      input.value = "";
      term.pending = null;
      updatePrompt();
      return;
    }
    if (e.key === "Escape") {
      if ($("terminal").classList.contains("max")) toggleMax(false);
      else input.value = "";
    }
  });

  const ta = $("editorText");
  /* vi (js/core/vim.js): NORMAL mode keys go to the Vim model, INSERT mode types into the textarea.
   * nano: always typing, with its ^O ^X ^K ^U ^W ^G ^C ^_ keys and the two help lines at the bottom. */
  function vimShow(out) {
    const v = editor.vim;
    if (!v) return;
    if (ta.value !== v.text) {
      const top = ta.scrollTop;
      ta.value = v.text;
      ta.scrollTop = top;
    }
    const block = v.mode === "NORMAL" && v.pos < v.text.length && v.text[v.pos] !== "\n";
    ta.setSelectionRange(v.pos, block ? v.pos + 1 : v.pos);
    setMode(v.mode === "NORMAL" ? (v.pending ? `NORMAL  ${v.pending}` : "NORMAL") : `-- ${v.mode} --`);
    gutter();
    if (out && out.msg) $("editorStatus").textContent = out.msg;
  }
  function openPrompt(prefix, then) {
    editor.prompt = { prefix, then };
    $("vimPrefix").textContent = prefix;
    $("vimForm").hidden = false;
    $("vimInput").value = "";
    $("vimInput").focus();
  }
  function vimResult(out) {
    if (!out) return vimShow(null);
    if (out.prompt) return openPrompt(out.prompt);
    if (out.ex) return runVim(out.ex);
    vimShow(out);
  }
  // the textarea's caret after a click, in NORMAL mode, is where vi's cursor goes
  ta.addEventListener("mouseup", () => {
    if (editor.vim && editor.vim.mode === "NORMAL") {
      editor.vim.pos = ta.selectionStart;
      editor.vim.clamp();
      vimShow(null);
    }
  });
  ta.addEventListener("input", () => {
    if (editor.vim) editor.vim.sync(ta.value, ta.selectionStart);
    if (!editor.vim && editor.kind !== "nano") setMode("INSERT");
    gutter();
  });
  ta.addEventListener("scroll", () => {
    $("editorGutter").scrollTop = ta.scrollTop;
  });
  const NANO_KEYS = {
    o: () => saveEditor(false),
    s: () => saveEditor(false),
    x: () =>
      $("editorText").value === editor.original
        ? closeEditor(true)
        : openPrompt("Save modified buffer? (Y/N)", (a) => {
            if (/^y/i.test(a)) saveEditor(true);
            else if (/^n/i.test(a)) runVim("q!");
          }),
    k: () => {
      const v = ta.value,
        p = ta.selectionStart;
      const a = v.lastIndexOf("\n", p - 1) + 1;
      let b = v.indexOf("\n", p);
      b = b < 0 ? v.length : b + 1;
      editor.cut = (editor.cutAt === a ? editor.cut || "" : "") + v.slice(a, b);
      editor.cutAt = a;
      ta.setRangeText("", a, b, "start");
      gutter();
    },
    u: () => {
      if (editor.cut) ta.setRangeText(editor.cut, ta.selectionStart, ta.selectionStart, "end");
      editor.cutAt = -1;
      gutter();
    },
    w: () =>
      openPrompt("Search:", (q) => {
        const at = ta.value.indexOf(q, ta.selectionStart + 1);
        const hit = at >= 0 ? at : ta.value.indexOf(q);
        if (q && hit >= 0) ta.setSelectionRange(hit, hit + q.length);
        else $("editorStatus").textContent = `[ "${q}" not found ]`;
      }),
    _: () => openPrompt("Enter line number:", (n) => runVim(String(Number(n) || 1))),
    c: () => {
      const before = ta.value.slice(0, ta.selectionStart).split("\n");
      $("editorStatus").textContent =
        `[ line ${before.length}/${ta.value.split("\n").length}, col ${before[before.length - 1].length + 1} ]`;
    },
    g: () => {
      $("editorStatus").textContent = T(
        "^O 保存  ^X 終了  ^K 行を切り取り  ^U 貼り付け  ^W 検索  ^_ 行へ移動  ^C 位置  (^ は Ctrl)",
      );
    },
  };
  ta.addEventListener("keydown", (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (e.key === "s" || e.key === "S") && editor.kind !== "nano") {
      e.preventDefault();
      saveEditor(false);
      return;
    }
    if (editor.kind === "nano" && ctrl && NANO_KEYS[e.key.toLowerCase()]) {
      e.preventDefault();
      NANO_KEYS[e.key.toLowerCase()]();
      return;
    }
    const v = editor.vim;
    if (v && v.mode === "NORMAL" && !e.isComposing) {
      if (ctrl && e.key !== "r") return; // the browser's own keys (copy, zoom…)
      e.preventDefault();
      vimResult(v.key(ctrl ? "C-r" : e.key));
      return;
    }
    if (composing(e)) return;
    if (e.key === "Tab") {
      e.preventDefault();
      const st = ta.selectionStart;
      ta.setRangeText("  ", st, ta.selectionEnd, "end");
      if (v) v.sync(ta.value, ta.selectionStart);
      gutter();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (v) {
        v.sync(ta.value, ta.selectionStart);
        v.key("Escape");
        vimShow(null);
      } else if (editor.kind !== "nano") {
        setMode("NORMAL");
        openPrompt(":");
      }
    }
  });
  $("vimForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const c = $("vimInput").value;
    const pr = editor.prompt || { prefix: ":" };
    editor.prompt = null;
    $("vimForm").hidden = true;
    if (pr.then) pr.then(c);
    else if (editor.vim && (pr.prefix === "/" || pr.prefix === "?")) vimShow(editor.vim.find(c, pr.prefix === "?"));
    else if (editor.vim) {
      const out = editor.vim.ex(c.replace(/^:/, ""));
      if (out === undefined) runVim(c);
      else vimShow(out);
    } else {
      setMode("INSERT");
      runVim(c);
    }
    if (!$("editorModal").hidden) ta.focus();
  });
  $("vimInput").addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !composing(e)) {
      e.preventDefault();
      $("vimForm").hidden = true;
      editor.prompt = null;
      if (!editor.vim) setMode("INSERT");
      ta.focus();
      vimShow(null);
    }
  });
  $("editorSave").onclick = () => saveEditor(true);
  $("termUndo").onclick = () => rewindOne();
  $("editorCancel").onclick = () => runVim("q!");
  $("editorClose").onclick = () => closeEditor(false);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const open = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".modal-backdrop"))]
      .reverse()
      .find((m) => !m.hidden && m.id !== "editorModal");
    if (open) {
      open.hidden = true;
      if (!$("viewMission").hidden) $("termInput").focus();
    }
  });
  window.addEventListener("beforeunload", (e) => {
    if (session && !session.completed && session.lines.length > 3 && !$("viewMission").hidden) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  route();
  // Fetched while the visitor reads the first screen, so a mission opens at once
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 200));
  if (document.readyState === "complete") idle(() => later().catch(() => {}));
  else window.addEventListener("load", () => idle(() => later().catch(() => {})), { once: true });
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
