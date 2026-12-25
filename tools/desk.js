#!/usr/bin/env node
/* Writes the first screen of the front page into the page itself, as a new visitor finds it: the incidents that ring,
 * the one on the desk, the log. In Japanese it goes into index.html (the elements of class "draft"), in the other
 * languages into js/i18n/<language>/desk.js. So the desk stands at the first paint, and nothing moves when the game's
 * scripts (on a phone two seconds later) have drawn the same: js/ui/home.js leaves what is right as it is.
 * The lines under the screens' heads are written too, with the places where they may break (js/ui/wrap.js).
 * Run after a change to these texts, to the first mission of a track or to wrap.js: npm run desk. tests/run-ui.js says
 * when it was forgotten. Needs Playwright's Chromium. */
"use strict";
/* global document, requestAnimationFrame */
const fs = require("fs");
const http = require("http");
const path = require("path");

const root = path.join(__dirname, "..");
const PAGE = path.join(root, "index.html");
const LANGS = ["ja", "ko", "en-GB", "zh-TW"];
const SCREENS = ["Shift", "Learn", "Ref", "Changes", "Survey", "Make"];
const pack = (lang) => path.join(root, "js/i18n", lang, "desk.js");

/** Every place that is written, as a selector: the drafts of index.html, and the lines under the heads. */
function places(html) {
  const drafts = [...html.matchAll(/<\w+[^>]*\bclass="(?:[^"]* )?draft"[^>]*>/g)].map(([tag]) => {
    const id = /\bid="([^"]+)"/.exec(tag);
    if (!id) throw new Error(`a draft needs an id: ${tag}`);
    return `#${id[1]}`;
  });
  return [...drafts, "#incHelp", ".queue-lead", ...SCREENS.map((name) => `#view${name} .lead`)];
}

/** Where a place's own HTML begins and ends in index.html. */
function inside(html, place) {
  let at = 0;
  for (const part of place.split(" ")) {
    at = html.indexOf(part[0] === "#" ? `id="${part.slice(1)}"` : `class="${part.slice(1)}"`, at);
    if (at < 0) throw new Error(`index.html has no ${place}`);
  }
  const tag = /<(\w+)[^<]*$/.exec(html.slice(0, at))[1];
  const start = html.indexOf(">", at) + 1;
  let depth = 1; // it may hold others of its kind
  for (const found of html.slice(start).matchAll(new RegExp(`<(/?)${tag}\\b`, "g"))) {
    depth += found[1] ? -1 : 1;
    if (!depth) return [start, start + found.index];
  }
  throw new Error(`${place} has no end`);
}

/** What the scripts draw for a visitor with nothing kept in the browser: place → HTML. */
async function drawn(browser, address, lang) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addCookies([{ name: "lang", value: lang, url: address }]);
  const page = await context.newPage();
  // what an earlier run wrote is not read back
  await page.route(/\/desk\.js/, (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
  await page.goto(address, { waitUntil: "load" });
  await page.waitForFunction(() => !document.querySelector(".draft"));
  // the marks of a line's breaks come before the next frame
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const out = await page.evaluate(
    (all) => Object.fromEntries(all.map((place) => [place, document.querySelector(place).innerHTML])),
    places(fs.readFileSync(PAGE, "utf8")),
  );
  await context.close();
  for (const place in out)
    out[place] = out[place]
      .replace(/\s*\n\s*/g, "")
      .replaceAll("\u2060", "&#8288;")
      .trim();
  return out;
}

/** The file of a language with its desk in it: [path, text]. */
function written(lang, desk) {
  if (lang === "ja") {
    let html = fs.readFileSync(PAGE, "utf8");
    for (const [place, inner] of Object.entries(desk)) {
      const [start, end] = inside(html, place);
      html = html.slice(0, start) + inner + html.slice(end);
    }
    return [PAGE, html];
  }
  const lines = Object.entries(desk).map(([place, inner]) => `  ${JSON.stringify(place)}: ${JSON.stringify(inner)},\n`);
  return [
    pack(lang),
    `// The first screen of the front page as it ends up in this language. Written by tools/desk.js (npm run desk).\nIG.i18n.desk({\n${lines.join("")}});\n`,
  ];
}

/** The files that no longer say what the scripts draw (tests/run-ui.js). */
async function stale(browser, address, langs = LANGS) {
  const out = [];
  for (const lang of langs) {
    const [file, text] = written(lang, await drawn(browser, address, lang));
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) out.push(path.relative(root, file));
  }
  return out;
}

async function main() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
  const server = http.createServer((req, res) => {
    const file = path.join(
      root,
      decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"),
    );
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": `${types[path.extname(file)] || "application/octet-stream"}; charset=utf-8` });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", () => done()));
  const address = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/`;
  const browser = await require("playwright").chromium.launch();
  for (const lang of LANGS) {
    const [file, text] = written(lang, await drawn(browser, address, lang));
    const same = fs.existsSync(file) && fs.readFileSync(file, "utf8") === text;
    if (!same) fs.writeFileSync(file, text);
    console.log(`${path.relative(root, file)}: ${same ? "as it was" : "written"}`);
  }
  await browser.close();
  server.close();
}

module.exports = { stale };
if (require.main === module) main();
