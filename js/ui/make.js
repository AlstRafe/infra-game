/* The mission editor (#/make, #/make/<id>) and a shared mission's page (#/share/<data>).
 * The missions themselves (what is kept, checked and put in a link) are js/game/custom.js. */
(function (IG) {
  "use strict";

  /**
   * @param {{store: any, esc: (s: any) => string, T: (s: string, v?: object) => string,
   *   toast: (s: string, ok?: boolean) => void, root: HTMLElement, onChange?: () => void}} o
   */
  IG.MakeUI = function (o) {
    const { store, esc, T, toast, root } = o;
    const C = IG.custom;
    const changed = () => o.onChange && o.onChange();
    const KIND_NAMES = {
      ran: "コマンドを実行した",
      file: "ファイルがある",
      nofile: "ファイルが無い",
      active: "サービスが動いている",
      inactive: "サービスが止まっている",
    };
    const shareUrl = async (spec) => {
      const u = new URL(location.href);
      u.hash = "#/share/" + (await C.encode(spec));
      return u.href;
    };
    // the link is shown in a box (copying can be refused), and copied where the browser allows it
    async function share(spec, box) {
      const url = await shareUrl(spec);
      box.hidden = false;
      const input = /** @type {HTMLInputElement} */ (box.querySelector("input"));
      input.value = url;
      input.select();
      try {
        await navigator.clipboard.writeText(url);
        toast(T("共有リンクをコピーしました"), true);
      } catch (e) {
        toast(T("共有リンクを表示しました。コピーして渡してください"));
      }
    }
    const linkBox = () =>
      `<p class="make-link" hidden><label>${T("共有リンク")}<input type="text" readonly spellcheck="false"></label><small>${T("リンクにミッションそのものが入っています。サーバーには送りません。")}</small></p>`;

    /* ------------------------------------------------ my missions */
    function showList() {
      const rows = store.list
        .map(
          (s) => `<li data-id="${esc(s.id)}">
            <div><b>${esc(s.title || T("無題のミッション"))}</b><small>${T("目標 {n} 個", { n: s.objectives.length })}</small></div>
            <div class="make-acts">
              <a class="btn primary small" href="#/play/${esc(s.id)}">${T("遊ぶ")}</a>
              <a class="btn ghost small" href="#/make/${esc(s.id)}">${T("編集")}</a>
              <button class="btn ghost small" type="button" data-share>${T("共有リンク")}</button>
              <button class="link-btn" type="button" data-del>${T("削除")}</button>
            </div>
            ${linkBox()}
          </li>`,
        )
        .join("");
      root.innerHTML = `
        <p class="go"><a class="btn primary" href="#/make/new">${T("新しいミッションを作る")}</a></p>
        ${rows ? `<ol class="make-list">${rows}</ol>` : `<p class="empty">${T("まだありません。フリーラボの環境に、ファイル・止めたサービス・目標を足して作ります。")}</p>`}`;
      root.querySelectorAll(".make-list li").forEach((/** @type {HTMLElement} */ li) => {
        const spec = store.get(li.dataset.id);
        /** @type {HTMLElement} */ (li.querySelector("[data-share]")).onclick = () =>
          share(spec, li.querySelector(".make-link"));
        /** @type {HTMLElement} */ (li.querySelector("[data-del]")).onclick = () => {
          if (!confirm(T("「{title}」を削除しますか？", { title: spec.title || T("無題のミッション") }))) return;
          store.remove(spec.id);
          changed();
          showList();
        };
      });
    }

    /* ------------------------------------------------ the editor */
    function hostSelect(name, value) {
      return `<select name="${name}">${C.HOSTS.map((h) => `<option${h === value ? " selected" : ""}>${h}</option>`).join("")}</select>`;
    }
    function fileRow(f, i) {
      return `<li class="make-row" data-i="${i}">
        <label>${T("場所")}<input name="fpath" value="${esc(f.path)}" placeholder="/home/operator/notes.txt" spellcheck="false"></label>
        <label class="wide">${T("中身")}<textarea name="ftext" rows="4" spellcheck="false">${esc(f.text)}</textarea></label>
        <button class="link-btn" type="button" data-rm="file">${T("削除")}</button>
      </li>`;
    }
    function objRow(ob, i) {
      const kinds = C.KINDS.map(
        (k) => `<option value="${k}"${k === ob.kind ? " selected" : ""}>${T(KIND_NAMES[k])}</option>`,
      ).join("");
      return `<li class="make-row" data-i="${i}" data-kind="${ob.kind}">
        <label class="wide">${T("目標 {n}", { n: i + 1 })}<input name="otitle" value="${esc(ob.title)}" placeholder="${esc(T("例: Web サーバーを復旧する"))}"></label>
        <label>${T("確かめること")}<select name="okind">${kinds}</select></label>
        <label class="o-host">${T("ホスト")}${hostSelect("ohost", ob.host)}</label>
        <label class="o-target">${T("ファイルの場所 / サービス名")}<input name="otarget" value="${esc(ob.target)}" spellcheck="false"></label>
        <label class="o-text">${T("含む文字")}<input name="otext" value="${esc(ob.text)}" spellcheck="false"></label>
        <label class="wide">${T("ヒント（任意）")}<input name="ohint" value="${esc(ob.hint)}"></label>
        <button class="link-btn" type="button" data-rm="obj">${T("削除")}</button>
      </li>`;
    }
    function read(form, spec) {
      const all = (n) => Array.from(form.querySelectorAll(`[name="${n}"]`)).map((/** @type {any} */ e) => e.value);
      const fp = all("fpath"),
        ft = all("ftext");
      const ot = all("otitle"),
        ok = all("okind"),
        oh = all("ohost"),
        og = all("otarget"),
        ox = all("otext"),
        oi = all("ohint");
      const f = form.elements;
      return Object.assign({}, spec, {
        title: f.title.value,
        story: f.story.value,
        par: Math.round(Number(f.par.value) * 60) || 600,
        host: f.host.value,
        files: fp.map((path, i) => ({ path, text: ft[i] })),
        setup: f.setup.value,
        objectives: ot.map((title, i) => ({
          title,
          kind: ok[i],
          host: oh[i],
          target: og[i],
          text: ox[i],
          hint: oi[i],
        })),
        solution: f.solution.value,
      });
    }
    function showEdit(id) {
      let spec = id === "new" ? null : store.get(id);
      if (!spec)
        spec = C.clean({
          id: C.newId(),
          objectives: [{ title: "", kind: "ran", host: "bastion", target: "", text: "", hint: "" }],
        });
      // rows typed but not yet in the mission (a file or an objective with nothing filled in) stay on screen
      let draft = { files: spec.files.slice(), objectives: spec.objectives.slice() };
      const render = () => {
        root.innerHTML = `
        <form class="make-form" novalidate>
          <label class="wide">${T("タイトル")}<input name="title" maxlength="${C.LIMIT.title}" value="${esc(spec.title)}" placeholder="${esc(T("例: 夜間バッチが止まった"))}"></label>
          <label class="wide">${T("状況説明（段落は空行で区切ります）")}<textarea name="story" rows="5" maxlength="${C.LIMIT.story}">${esc(spec.story)}</textarea></label>
          <label>${T("目標時間（分）")}<input name="par" type="number" min="1" max="120" value="${Math.round(spec.par / 60)}"></label>
          <fieldset>
            <legend>${T("ファイル")}</legend>
            <p class="note">${T("フリーラボの環境（bastion・lab-ubuntu・lab-rhel ほか）に置くファイルです。")}</p>
            <label>${T("置くホスト")}${hostSelect("host", spec.host)}</label>
            <ol class="make-rows">${draft.files.map(fileRow).join("")}</ol>
            <button class="btn ghost small" type="button" data-add="file">${T("ファイルを追加")}</button>
          </fieldset>
          <label class="wide">${T("準備のコマンド（1 行に 1 つ。開始前に bastion で実行します）")}<textarea name="setup" rows="3" spellcheck="false" placeholder="${esc(T("例: chmod 000 /home/operator/app/run.sh"))}">${esc(spec.setup.join("\n"))}</textarea></label>
          <fieldset>
            <legend>${T("目標")}</legend>
            <ol class="make-rows">${draft.objectives.map(objRow).join("")}</ol>
            <button class="btn ghost small" type="button" data-add="obj">${T("目標を追加")}</button>
          </fieldset>
          <label class="wide">${T("模範解答（1 行に 1 コマンド。任意）")}<textarea name="solution" rows="4" spellcheck="false">${esc(spec.solution.join("\n"))}</textarea></label>
          <ul class="make-problems" aria-live="polite"></ul>
          <p class="make-acts">
            <button class="btn primary" type="submit" data-go="play">${T("保存して遊ぶ")}</button>
            <button class="btn ghost" type="submit" data-go="save">${T("保存")}</button>
            <button class="btn ghost" type="submit" data-go="share">${T("保存して共有リンク")}</button>
            <a class="btn ghost" href="#/make">${T("一覧へ")}</a>
          </p>
          ${linkBox()}
        </form>`;
        const form = /** @type {HTMLFormElement} */ (root.querySelector("form"));
        const sync = () => {
          const s = read(form, spec);
          spec = Object.assign(spec, C.clean(s), { id: spec.id });
          draft = { files: s.files, objectives: s.objectives };
        };
        form.querySelectorAll("[data-add]").forEach((/** @type {HTMLElement} */ b) => {
          b.onclick = () => {
            sync();
            if (b.dataset.add === "file" && draft.files.length < C.LIMIT.files)
              draft.files.push({ path: "", text: "" });
            if (b.dataset.add === "obj" && draft.objectives.length < C.LIMIT.objectives)
              draft.objectives.push({ title: "", kind: "ran", host: "bastion", target: "", text: "", hint: "" });
            render();
          };
        });
        form.querySelectorAll("[data-rm]").forEach((/** @type {HTMLElement} */ b) => {
          b.onclick = () => {
            sync();
            const i = Number(/** @type {HTMLElement} */ (b.closest("[data-i]")).dataset.i);
            (b.dataset.rm === "file" ? draft.files : draft.objectives).splice(i, 1);
            render();
          };
        });
        form.querySelectorAll('[name="okind"]').forEach((/** @type {HTMLSelectElement} */ s) => {
          s.onchange = () => {
            const row = /** @type {HTMLElement} */ (s.closest("[data-kind]"));
            row.dataset.kind = s.value;
          };
        });
        form.onsubmit = async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          const go = /** @type {HTMLElement} */ (e.submitter)?.dataset.go || "save";
          sync();
          const p = C.problems(spec);
          form.querySelector(".make-problems").innerHTML = p.map((t) => `<li>${esc(t)}</li>`).join("");
          if (p.length) {
            toast(p[0]);
            return;
          }
          const saved = store.put(spec);
          if (!saved) {
            toast(T("保存できるのは {n} 個までです", { n: C.LIMIT.mine }));
            return;
          }
          spec = saved;
          changed();
          if (go === "play") location.hash = `#/play/${saved.id}`;
          else if (go === "share") await share(saved, form.querySelector(".make-link"));
          else {
            toast(T("保存しました"), true);
            if (location.hash !== `#/make/${saved.id}`) history.replaceState(null, "", `#/make/${saved.id}`);
          }
        };
      };
      render();
    }

    /* ------------------------------------------------ a shared mission */
    async function showShare(data) {
      root.innerHTML = `<p class="empty">${T("読み込んでいます…")}</p>`;
      const spec = await C.decode(data);
      if (!spec || !spec.objectives.length) {
        root.innerHTML = `<p class="empty">${T("このリンクのミッションは読み込めませんでした。リンクが途中で切れていないか確かめてください。")}</p>
          <p class="go"><a class="btn ghost" href="#/make">${T("自作ミッションへ")}</a></p>`;
        return;
      }
      const mine = store.get(spec.id);
      const story = spec.story ? spec.story.split(/\n\s*\n/) : [];
      root.innerHTML = `
        <div class="make-share">
          <p class="note">${T("共有されたミッション（作った人の言葉のまま表示しています）")}</p>
          <h2></h2>
          <div class="make-story">${story.map(() => "<p></p>").join("")}</div>
          <h3>${T("目標")}</h3>
          <ol class="make-goals">${spec.objectives.map(() => "<li><b></b><small></small></li>").join("")}</ol>
          <p class="make-acts">
            <button class="btn primary" type="button" data-add>${T(mine ? "最新にして遊ぶ" : "追加して遊ぶ")}</button>
            <a class="btn ghost" href="#/make">${T("自作ミッションへ")}</a>
          </p>
        </div>`;
      // the author's own words go in as text, never as markup
      root.querySelector("h2").textContent = spec.title || T("無題のミッション");
      root.querySelectorAll(".make-story p").forEach((p, i) => (p.textContent = story[i].trim()));
      root.querySelectorAll(".make-goals li").forEach((li, i) => {
        li.querySelector("b").textContent = spec.objectives[i].title;
        li.querySelector("small").textContent = C.describe(spec.objectives[i]);
      });
      /** @type {HTMLElement} */ (root.querySelector("[data-add]")).onclick = () => {
        const saved = store.put(spec);
        if (!saved) {
          toast(T("保存できるのは {n} 個までです", { n: C.LIMIT.mine }));
          return;
        }
        changed();
        location.hash = `#/play/${saved.id}`;
      };
    }

    return { showList, showEdit, showShare };
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
