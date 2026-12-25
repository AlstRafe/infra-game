/* What the first paint has to know, before the game's scripts are in (loaded in <head>; css/app.css "the first paint").
 * index.html holds the desk as a new visitor finds it (tools/desk.js writes it there) and the heads of the other screens,
 * so the page stands at once instead of growing when the scripts have run:
 * - <html data-opening="ref">: the screen the address asks for. Nobody sees the home first on the way to a command.
 *   js/ui/app.js takes it away when it draws a screen.
 * - <html data-known>: this browser holds progress, so the desk in index.html is not this visitor's: it keeps its place,
 *   and its words wait for js/ui/home.js.
 * - <html class="in-list">: CoreLab is one of the sites of a list (served under /infra/), so there is a way back to it. */
(function () {
  "use strict";
  if (typeof document === "undefined") return; // the tools and the tests run the game's scripts without a page
  const root = document.documentElement;
  const hash = location.hash;
  // a screen whose head is written in index.html, else one that the scripts draw whole (a mission, a drill, a search)
  const head = /^#\/(?:(ref|shift|changes|survey|make)(?=$|[/?])|(learn)$)/.exec(hash);
  const drawn = /^#\/(?:play|drill|exam|today|daily|review|roadmap|search|q|share|learn)(?=$|[/?])/.test(hash);
  root.dataset.opening = head ? head[1] || head[2] : drawn ? "drawn" : "home";
  try {
    if (/"xp":[1-9]/.test(localStorage.getItem("corelab.progress.v2") || "")) root.dataset.known = "";
  } catch (e) {
    /* storage blocked: nothing is kept, so everyone is new */
  }
  if (/^https?:$/.test(location.protocol) && !/^\/(index\.html)?$/.test(location.pathname))
    root.classList.add("in-list");
})();
