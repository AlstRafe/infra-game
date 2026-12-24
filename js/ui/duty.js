/* 当番（#/shift、js/game/shift.js）の画面と、クリアの画面に出る障害報告書（js/game/report.js）。 */
(function (IG) {
  "use strict";
  const esc = IG.util.escapeHtml;
  const T = IG.t;
  /** @type {(id: string) => any} */
  const $ = (id) => document.getElementById(id);

  /* ------------------------------------------------------------ the shift */
  IG.Duty = function (ctx) {
    const { progress, fmtTime } = ctx;
    let shift = null;
    let told = false; // that the time is up
    let last = null; // { shift, sum, best }: the result shown after a shift
    let every = false; // draw from every mission, not only from those the player has come to

    const allTracks = IG.tracks.map((t) => t.id);
    const count = (tracks, all) => T("{n} 件", { n: IG.shiftPool(progress, tracks, all).length });
    function setup() {
      const best = progress.data.shifts || {};
      const scope = (all, name, words) =>
        `<label class="opt"><input type="radio" name="scope" value="${all ? "all" : ""}"${all === every ? " checked" : ""}><span><b>${name}</b><small>${words} · ${count(allTracks, all)}</small></span></label>`;
      return `<form class="shift-form" id="shiftForm">
        <fieldset><legend>${T("時間")}</legend>${IG.SHIFT_MINUTES.map(
          (n, i) =>
            `<label class="opt"><input type="radio" name="minutes" value="${n}"${i ? "" : " checked"}><span><b>${T("{n} 分", { n })}</b><small>${best[n] ? T("最高 {n} 件 · 平均 {t}", { n: best[n].fixed, t: fmtTime(best[n].mean) }) : T("記録なし")}</small></span></label>`,
        ).join("")}</fieldset>
        <fieldset><legend>${T("鳴る範囲")}</legend>${scope(false, T("進んだところまで"), T("クリアしたものと、その次"))}${scope(true, T("全ミッション"), T("まだ解いていない先のものも"))}</fieldset>
        <fieldset><legend>${T("鳴る分野")}</legend>${IG.tracks
          .map(
            (t) =>
              `<label class="opt"><input type="checkbox" name="track" value="${t.id}" checked><span><b>${esc(t.name)}</b><small data-track="${t.id}">${count([t.id], every)}</small></span></label>`,
          )
          .join("")}</fieldset>
        <p class="desc">${T("クリア済みのものも、もう一度鳴ります。")}</p>
        <p><button class="btn primary" type="submit">${T("当番に入る")}</button></p>
      </form>`;
    }
    function running() {
      return `<div class="shift-now"><p class="shift-left"><b>${fmtTime(shift.left())}</b><span>${T("残り")}</span></p>
        <p>${T("いま鳴っている障害")}: <b>${esc(IG.mission(shift.current).title)}</b></p>
        <p><a class="btn primary" href="#/play/${shift.current}">${T("障害に戻る")}</a> <button class="btn ghost" type="button" id="shiftEnd">${T("当番を終える")}</button></p></div>`;
    }
    function result() {
      const { sum, best } = last;
      const rows = last.shift.done
        .map(
          (d) =>
            `<tr class="${d.gaveUp ? "gave" : d.time <= d.par ? "ok" : "late"}"><td><a href="#/play/${d.id}">${esc(d.title)}</a></td><td>${fmtTime(d.time)}</td><td>${fmtTime(d.par)}</td><td>${d.gaveUp ? T("解答を見た") : d.time <= d.par ? T("目標内") : T("目標超え")}</td></tr>`,
        )
        .join("");
      const left = last.shift.handedOver ? IG.mission(last.shift.handedOver) : null;
      return `<div class="shift-result"><h2>${best ? T("自己最高です") : T("当番の結果")}</h2>
        <dl class="log wide"><div><dt>${T("直した障害")}</dt><dd>${sum.fixed}</dd></div><div><dt>${T("目標時間内")}</dt><dd>${sum.onTime}</dd></div><div><dt>${T("直すまでの平均")}</dt><dd>${sum.fixed ? fmtTime(sum.mean) : "–"}</dd></div><div><dt>${T("ヒント")}</dt><dd>${sum.hints}</dd></div></dl>
        ${rows ? `<div class="scroll-x"><table class="shift-table"><thead><tr><th>${T("障害")}</th><th>${T("時間")}</th><th>${T("目標時間")}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : ""}
        ${left ? `<p class="desc">${T("引き継いだ障害")}: <a href="#/play/${left.id}">${esc(left.title)}</a></p>` : ""}
        <h2>${T("もう一度")}</h2></div>`;
    }
    function render() {
      $("shiftBody").innerHTML = shift ? running() : (last ? result() : "") + setup();
    }
    function ring(id) {
      ctx.start(id);
    }
    function finish() {
      const sum = shift.end();
      last = { shift, sum, best: progress.recordShift(shift.minutes, sum) };
      shift = null;
      if (location.hash === "#/shift") render();
      else location.hash = "#/shift";
    }
    $("shiftBody").addEventListener("change", (e) => {
      if (e.target.name !== "scope") return;
      every = !!e.target.value;
      for (const el of $("shiftBody").querySelectorAll("[data-track]"))
        el.textContent = count([el.dataset.track], every);
    });
    $("shiftBody").addEventListener("submit", (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const tracks = f.getAll("track").map(String);
      const pool = IG.shiftPool(progress, tracks, every);
      if (!pool.length) return ctx.toast(T("鳴らせるミッションがありません。分野を選んでください。"));
      shift = new IG.Shift({ minutes: Number(f.get("minutes")), pool });
      told = false;
      last = null;
      ring(shift.next());
    });
    $("shiftBody").addEventListener("click", (e) => {
      if (e.target.closest("#shiftEnd")) finish();
    });
    $("shiftBar").addEventListener("click", (e) => {
      if (e.target.closest("button")) finish();
    });

    return {
      render,
      /* every half second while a mission is open (app.js onTick) */
      tick(session) {
        const bar = $("shiftBar");
        const on = !!shift && session.m.id === shift.current;
        bar.hidden = !on;
        if (!on) return;
        const text = `${T("当番 残り {time}", { time: fmtTime(shift.left()) })} · ${T("直した障害 {n} 件", { n: shift.done.length })}`;
        if (!bar.firstChild)
          bar.innerHTML = `<span></span> <button type="button" class="link-btn">${T("当番を終える")}</button>`;
        if (bar.firstChild.textContent !== text) bar.firstChild.textContent = text;
        if (shift.over() && !told) {
          told = true;
          ctx.toast(T("当番の時間が終わりました。この障害を直すと結果が出ます。"));
        }
      },
      /* a mission was cleared: → what the result's main button does next, or null outside a shift */
      cleared(session) {
        if (!shift || session.m.id !== shift.current) return null;
        shift.solved(session);
        return shift.over()
          ? { label: `${T("当番の結果へ")} →`, go: finish }
          : { label: `${T("次の障害へ")} →`, go: () => ring(shift.next()) };
      },
    };
  };

  /* ------------------------------------------------------------ the report */
  IG.ReportForm = function (ctx) {
    const R = IG.report;
    const ASK = () => ({
      impact: T("だれが、何を、どのくらいの時間できなかったか"),
      cause: T("何が起きていたか。それはなぜ起きたか"),
      action: T("どうやって見つけ、何を変えたか"),
      prevent: T("同じことを起こさないために、次に何をするか"),
    });
    const box = $("rReportBody");
    let now = null; // the report being written
    let points = [];

    const save = () => ctx.reports.put(Object.assign({}, now, { at: Date.now() }));
    function score() {
      const n = points.filter((_, i) => now.checks[i]).length;
      box.querySelector(".rep-score").textContent = T("{n} / {all} 点を書けていました", { n, all: points.length });
    }
    function show(session) {
      const m = session.m;
      const old = ctx.reports.get(m.id) || {};
      points = m.debrief.points || [];
      now = {
        id: m.id,
        title: m.title,
        at: Date.now(),
        time: session.result.time,
        rows: R.timeline(session),
        checks: [],
      };
      for (const f of R.FIELDS) now[f] = old[f] || "";
      const names = R.NAMES(),
        ask = ASK();
      $("rReport").open = false;
      box.innerHTML = `<p class="muted">${T("現場では、直したあとに報告書を書きます。経過はもう入っています。書いたものはこのブラウザにだけ残ります。")}</p>
        <h4>${T("経過")}</h4><ol class="rep-rows">${now.rows.map((r) => `<li><time>${R.clock(r.at)}</time><span>${esc(r.text)}${r.cmd ? ` <code>${esc(r.cmd)}</code>` : ""}</span></li>`).join("")}</ol>
        ${R.FIELDS.map((f) => `<label class="rep-field"><b>${names[f]}</b><small>${ask[f]}</small><textarea data-field="${f}" rows="2" maxlength="4000">${esc(now[f])}</textarea></label>`).join("")}
        <p class="rep-actions">${points.length ? `<button type="button" class="btn small primary" data-rep="check">${T("要点と照らす")}</button> ` : ""}<button type="button" class="btn small ghost" data-rep="copy">${T("Markdown をコピー")}</button> <button type="button" class="btn small ghost" data-rep="save">${T("ファイルに保存")}</button></p>
        <div class="rep-check" hidden><h4>${T("書けていた要点に印を付けてください")}</h4><ul>${points.map((p, i) => `<li><label><input type="checkbox" data-point="${i}"><span>${ctx.inlineCode(p, true)}</span></label></li>`).join("")}</ul><p class="rep-score" aria-live="polite"></p></div>`;
    }
    box.addEventListener("input", (e) => {
      if (!now) return;
      if (e.target.dataset.field) now[e.target.dataset.field] = e.target.value;
      if (e.target.dataset.point) {
        now.checks[Number(e.target.dataset.point)] = e.target.checked;
        score();
      }
      save();
    });
    box.addEventListener("click", (e) => {
      const b = e.target.closest("[data-rep]");
      if (!b || !now) return;
      if (b.dataset.rep === "check") {
        box.querySelector(".rep-check").hidden = false;
        score();
      } else if (b.dataset.rep === "copy") {
        const text = R.markdown(now);
        const fail = () => ctx.toast(T("コピーできませんでした"));
        if (navigator.clipboard)
          navigator.clipboard.writeText(text).then(() => ctx.toast(T("コピーしました"), true), fail);
        else fail();
      } else ctx.download(R.markdown(now), `corelab-report-${now.id}.md`, "text/markdown");
    });
    return { show };
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
