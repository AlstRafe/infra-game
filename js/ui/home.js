/* ホーム = 当番の机（index.html の #viewHome、css の「desk」）。左に鳴っている障害、中央に選んだ障害とターミナル、
 * 右にデータセンターと自分の記録。中央のターミナルに 1 行打つと、そのコマンドからミッションが始まる。
 * 下に全ミッション、ほかにできること、キャリア。ctx は app.js の共有部分（進捗、部品、ミッションの始め方）。 */
(function (IG) {
  "use strict";
  const esc = IG.util.escapeHtml;
  const T = IG.t;
  /** @type {(id: string) => any} */
  const $ = (id) => document.getElementById(id);
  // how loud an incident rings: from the mission's difficulty
  const SEV = ["", "SEV3", "SEV2", "SEV1"];

  // unless it says so already: a new visitor's desk stands in the page from the start (tools/desk.js)
  const put = (id, html) => IG.wrap.put($(id), html);

  IG.Home = function (ctx) {
    const { progress, fmtTime, starText, inlineCode, trackOf } = ctx;
    let view = null; // the data center's canvas
    let picked = null; // the incident on the desk

    /* What rings: the next mission of each track; when all is fixed, the ones not yet at ★3, else a drill
       whose fault differs every time. */
    function ringing() {
      const next = IG.tracks.map((t) => IG.missionsOf(t.id).find((m) => !progress.cleared(m.id))).filter(Boolean);
      if (next.length) return next;
      const again = IG.missions.filter((m) => !m.sandbox && progress.stars(m.id) < 3);
      return (again.length ? again : IG.missions.filter((m) => m.id === "basics-09")).slice(0, 6);
    }
    /* The first command of the reference solution: enough to get going, not the answer. */
    const firstLine = (m) => {
      const line = (m.solution || [])[0];
      return typeof line === "string" && line.length <= 60 && !line.includes("\n") ? line : "help";
    };
    /* Where it happens: the server the player logs in to first, else the track. */
    const place = (m) => {
      const host = /^ssh (?:\w+@)?([\w-]+)$/.exec(firstLine(m));
      const name = trackOf(m.track).label;
      return host ? `${host[1]} / ${name}` : name;
    };

    function renderQueue() {
      const list = ringing();
      if (!picked || !list.some((m) => m.id === picked)) {
        const nx = ctx.nextMission();
        picked = (list.find((m) => nx && m.id === nx.id) || list[0]).id;
      }
      put(
        "alertList",
        list
          .map(
            (m) => `<li><button type="button" class="alert" data-alert="${m.id}" aria-pressed="${m.id === picked}">
            <span class="sev s${m.difficulty}">${SEV[m.difficulty]}</span>
            <span><b>${esc(m.title)}</b><small>${esc(place(m))}<span class="t">${T("目標時間 {time}", { time: fmtTime(m.par) })}</span></small></span>
          </button></li>`,
          )
          .join(""),
      );
      renderIncident(IG.mission(picked));
    }
    function renderIncident(m) {
      put("incTitle", esc(m.title));
      put("incSummary", esc(m.summary));
      put("incPar", fmtTime(m.par));
      put("incOut", m.story.map((p) => `<p>${inlineCode(p, true)}</p>`).join(""));
      put("incGoals", m.objectives.map((o) => `<li>${esc(o.title)}</li>`).join(""));
      const line = firstLine(m);
      put(
        "incFirst",
        `<button type="button" class="run-first" data-first="${esc(line)}" title="${T("押すと、このコマンドから始まります")}"><code>${esc(line)}</code></button>`,
      );
      $("incInput").value = "";
    }

    function renderLog() {
      const all = IG.missions.filter((m) => !m.sandbox);
      const done = all.filter((m) => progress.cleared(m.id));
      const r = progress.rank();
      const rows = [[T("直した障害"), `${done.length} / ${all.length}`]];
      if (done.length) {
        const timed = done.filter((m) => (progress.data.missions[m.id] || {}).best);
        const mean = (f) => Math.round(timed.reduce((n, m) => n + f(m), 0) / timed.length);
        rows.push([T("獲得 ★"), `${all.reduce((n, m) => n + progress.stars(m.id), 0)} / ${all.length * 3}`]);
        if (timed.length)
          rows.push([
            T("直すまでの平均"),
            `${fmtTime(mean((m) => progress.data.missions[m.id].best))}<small>${T("目標時間 {time}", { time: fmtTime(mean((m) => m.par)) })}</small>`,
          ]);
      }
      const streak = progress.streak();
      if (streak) rows.push([T("学習の連続"), T("{n} 日", { n: streak })]);
      rows.push([
        T("いまのランク"),
        `${esc(r.cur.name)}${r.next ? `<small>${progress.data.xp} / ${r.next.xp} XP</small>` : ""}`,
      ]);
      put("homeLog", rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join(""));
    }

    function renderTracks() {
      const nx = ctx.nextMission();
      $("trackList").innerHTML = IG.tracks
        .map((t) => {
          const ms = IG.missionsOf(t.id);
          const done = ms.filter((m) => progress.cleared(m.id)).length;
          return `<article class="track" data-track="${t.id}"><h3>${esc(t.name)}<span class="track-count">${done}/${ms.length}</span></h3>
          <ol class="mission-list">${ms
            .map((m, i) => {
              const st = progress.stars(m.id);
              // before a clear: the time for ★3; after: one's own best
              const best = st ? (progress.data.missions[m.id] || {}).best : 0;
              const cls = [st ? "cleared" : "", nx && nx.id === m.id ? "next" : ""].join(" ");
              const num = st ? "✓" : String(i + 1).padStart(2, "0");
              return `<li><a class="mission-row ${cls}" href="#/play/${m.id}" title="${esc(m.summary)}">
              <span class="num" aria-hidden="true">${num}</span>
              <span class="what"><strong>${esc(m.title)}</strong></span>
              <span class="meta">${st ? `<span class="stars" role="img" aria-label="★${st}/3">${starText(st)}</span>` : `<span class="sev s${m.difficulty}">${SEV[m.difficulty]}</span>`}<span class="par">${fmtTime(best || m.par)}</span></span>
            </a></li>`;
            })
            .join("")}</ol></article>`;
        })
        .join("");
    }

    /* The other ways in, each with what it holds or where the player is in it */
    function renderWays() {
      const topics = IG.drillTopics();
      const units = topics.flatMap((t) => IG.drillUnits(t));
      const due = progress.srsDue().length;
      const next = topics.map((t) => ({ t, d: progress.nextDrill(t) })).find((x) => x.d) || null;
      const R = IG.cmdref;
      const best = Object.entries(progress.data.shifts || {}).sort((a, b) => b[1].fixed - a[1].fixed)[0];
      const ways = [
        [
          "#/shift",
          T("当番に入る"),
          T("15 分、30 分、60 分のあいだ、障害が 1 件ずつ鳴ります。直すまでの平均時間がわかります。"),
          best ? T("最高 {n} 件（{m} 分）", { n: best[1].fixed, m: best[0] }) : "",
        ],
        [
          "#/today",
          T("今日の 5 問"),
          T("間違えた問題は 1・2・4・8・16 日後に出ます"),
          progress.dailyDone() ? T("今日は済み") : due ? T("復習 {n} 問", { n: due }) : "",
        ],
        [
          "#/learn",
          T("ラーニング"),
          T(
            "入門からエキスパートまで 5 段階。どの問題にも公式ドキュメントの出典があり、認定資格の模擬試験も解けます。",
          ),
          next
            ? `${trackOf(next.t).short} Lv${next.d.n}`
            : T("{n} 問", { n: units.reduce((n, u) => n + u.qs.length, 0) }),
        ],
        [
          "#/ref",
          T("コマンド辞典"),
          T("名前からでも、やりたいことからでも。使用例と関連コマンド、公式ドキュメントまで一度にたどれます。"),
          T("{n} コマンド", { n: R.entries.filter((e) => !e.same).length }),
        ],
        [
          "#/play/sandbox",
          T("フリーラボ"),
          T("目標のない砂場です。サーバーもクラスタもクラウドも、本物そっくりの環境で好きなだけ試せます。"),
          "",
        ],
        [
          "#/survey",
          T("インフラ業務の力だめし"),
          T(
            "15 問に答えると、分野ごとの正解数、補うとよいところ、向いている仕事がわかり、7 日間で解くミッションまで出ます。",
          ),
          "",
        ],
        [
          "#/make",
          T("ミッションを作る"),
          T("ファイルを置き、サービスを止め、目標を決めるだけ。作ったミッションはリンクにして人に渡せます。"),
          "",
        ],
      ];
      $("homeWays").innerHTML = ways
        .map(
          ([href, name, words, now]) =>
            `<li><a href="${href}"><b>${esc(name)}</b>${now ? `<i>${esc(now)}</i>` : ""}<span>${esc(words)}</span></a></li>`,
        )
        .join("");
    }

    function renderCareer() {
      const r = progress.rank();
      $("rankNow").textContent = r.cur.name;
      $("rankNext").textContent = r.next
        ? T("次のランク「{rank}」まで {xp} XP", { rank: r.next.name, xp: r.next.xp - progress.data.xp })
        : T("最高ランク到達");
      $("rankLadder").innerHTML = IG.ranks
        .map(
          (k, i) =>
            `<li class="${i < r.idx ? "reached" : ""} ${i === r.idx ? "current" : ""}"${i === r.idx ? ' aria-current="step"' : ""}><span>${esc(k.name).replace("アーキ", "<wbr>アーキ")}</span><span>${k.xp} XP</span></li>`,
        )
        .join("");
      $("badgeList").innerHTML = Object.entries(IG.badges)
        .map(([id, b]) => {
          const got = progress.data.badges.includes(id);
          const label = got ? b.name : T("{name}（未獲得）", { name: b.name });
          // what earns it is written under the name (a title alone never shows on a phone)
          return `<li class="badge ${got ? "got" : ""}"><span aria-hidden="true">${esc(b.name)}</span><small aria-hidden="true">${esc(b.desc)}</small><span class="sr-only">${esc(label)}: ${esc(b.desc)}</span></li>`;
        })
        .join("");
    }

    function tip(h) {
      const el = $("homeTip");
      if (!h) {
        el.hidden = true;
        return;
      }
      const box = el.parentElement.getBoundingClientRect();
      el.innerHTML = `<strong>${esc(h.rack.title || h.rack.label)}</strong>${h.rack.info ? `<ul>${h.rack.info.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}`;
      el.hidden = false;
      // the pointer counts the window's own pixels, a length those of the chosen text size (--zoom, home-page common.css)
      el.style.left = `clamp(0px, calc(${h.x - box.left + 14}px / var(--zoom, 1)), calc(100% - ${el.offsetWidth}px))`;
      el.style.top = `clamp(0px, calc(${h.y - box.top + 14}px / var(--zoom, 1)), calc(100% - 60px))`;
    }

    function show() {
      renderQueue();
      renderLog();
      renderTracks();
      renderWays();
      renderCareer();
      $("exportReports").hidden = !ctx.reports.all().length;
      if (!view) {
        view = new IG.DC.View($("dcHome"), {
          rackLabels: false,
          onHover: tip,
          onClick: (r) => {
            if (r.mission) location.hash = `#/play/${r.mission}`;
          },
        });
      }
      view.setScene(IG.DC.sceneFromProgress(progress));
      requestAnimationFrame(() => view.resize());
    }

    $("alertList").addEventListener("click", (e) => {
      const b = e.target.closest("[data-alert]");
      if (!b) return;
      picked = b.dataset.alert;
      for (const x of $("alertList").querySelectorAll("[data-alert]"))
        x.setAttribute("aria-pressed", String(x.dataset.alert === picked));
      renderIncident(IG.mission(picked));
      // on a phone the desk is above the queue: bring it back into view
      if ($("incTitle").getBoundingClientRect().top < 0) $("incTitle").scrollIntoView({ block: "center" });
    });
    $("incForm").addEventListener("submit", (e) => {
      e.preventDefault();
      ctx.begin(picked, $("incInput").value.trim());
    });
    $("incFirst").addEventListener("click", (e) => {
      const b = e.target.closest("[data-first]");
      if (b) ctx.begin(picked, b.dataset.first);
    });
    // a click anywhere in the terminal is a click on its prompt, unless words are being selected
    $("incTerm").addEventListener("click", (e) => {
      if (!e.target.closest("button, a, code, input") && !String(getSelection())) $("incInput").focus();
    });

    return { show, redraw: () => view && view.resize() };
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
