/* Isometric "data center" renderer on a 2D canvas. Scenes are plain data, so the same
 * scene model can later drive a WebGL/three.js 3D view without touching game logic. */
(function (IG) {
  "use strict";

  // the dark plate's colours (css/app.css): neutral near-black, the status colours of the dark palette
  const STATE = {
    ok: "#8cc98e",
    warn: "#e8b866",
    bad: "#f08b7e",
    off: "#4a4b50",
    info: "#8fb3ff",
    ghost: "rgba(140,142,148,.25)",
  };
  // the LEDs and the traffic stand still for a visitor who asked for less motion
  const still = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  const TW = 34,
    TH = 17,
    RACK_H = 66,
    F = 0.78,
    SMALLEST_WITH_NAMES = 0.5;

  const short = (label) => (label.length > 18 ? label.slice(0, 17) + "…" : label);
  function iso(gx, gy, z = 0) {
    return { x: (gx - gy) * TW, y: (gx + gy) * TH - z };
  }
  function hexA(hex, a) {
    const h = hex.replace("#", "");
    const n = parseInt(
      h.length === 3
        ? h
            .split("")
            .map((c) => c + c)
            .join("")
        : h,
      16,
    );
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  function mix(hex, other, t) {
    const p = (s) => {
      const n = parseInt(s.replace("#", ""), 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    };
    const a = p(hex),
      b = p(other);
    return (
      "#" +
      a
        .map((v, i) =>
          Math.round(v + (b[i] - v) * t)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
    );
  }

  class View {
    constructor(canvas, opt = {}) {
      this.c = canvas;
      this.g = canvas.getContext("2d");
      this.scene = { zones: [], links: [] };
      this.hit = [];
      this.hover = null;
      this.onHover = opt.onHover || null;
      this.onClick = opt.onClick || null;
      this.compact = !!opt.compact;
      this.padLeft = opt.padLeft || (() => 0);
      this.over = opt.over || null; // an element that may lie over the picture (a phone: what the colours mean)
      this.rackLabels = opt.rackLabels !== false;
      this.t0 = performance.now();
      this.alive = true;
      this.resize = this.resize.bind(this);
      this.ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(this.resize) : null;
      if (this.ro) this.ro.observe(canvas);
      else window.addEventListener("resize", this.resize);
      // drawn only while on screen (the home's picture scrolls away; a phone need not keep painting it)
      this.seen = true;
      this.io =
        typeof IntersectionObserver !== "undefined"
          ? new IntersectionObserver((es) => (this.seen = es[es.length - 1].isIntersecting))
          : null;
      if (this.io) this.io.observe(canvas);
      canvas.addEventListener("mousemove", (e) => this.move(e));
      const leave = () => {
        this.hover = null;
        this.dirty = true;
        this.onHover && this.onHover(null);
      };
      // a finger does not leave: what it has touched stays shown until it touches something else or the page moves
      let finger = false;
      canvas.addEventListener("mouseleave", () => finger || leave());
      this.touched = (/** @type {any} */ e) => {
        if (e.type !== "scroll") finger = e.pointerType === "touch";
        if (finger && this.hover && e.target !== canvas) leave();
      };
      for (const type of ["pointerdown", "scroll"]) document.addEventListener(type, this.touched, { passive: true });
      canvas.addEventListener("click", (e) => {
        this.move(e);
        if (this.hover && this.onClick) this.onClick(this.hover.rack, this.hover.zone);
      });
      this.resize();
      this.loop = this.loop.bind(this);
      requestAnimationFrame(this.loop);
    }
    destroy() {
      this.alive = false;
      if (this.ro) this.ro.disconnect();
      if (this.io) this.io.disconnect();
      for (const type of ["pointerdown", "scroll"]) document.removeEventListener(type, this.touched);
    }
    setScene(scene) {
      this.scene = scene;
      this.dirty = true;
    }
    // the layout size (clientWidth), not the box on screen: the page's scroll-linked motion scales the canvas
    resize() {
      // a larger text (--zoom, home-page common.css) enlarges the picture too: it gets as many pixels as it covers
      const zoom = parseFloat(getComputedStyle(this.c).getPropertyValue("--zoom")) || 1;
      const dpr = Math.min((window.devicePixelRatio || 1) * zoom, 2);
      this.w = Math.max(1, this.c.clientWidth);
      this.h = Math.max(1, this.c.clientHeight);
      this.c.width = Math.round(this.w * dpr);
      this.c.height = Math.round(this.h * dpr);
      this.dpr = dpr;
      this.dirty = true;
      const { over, c } = this,
        head = over && over.offsetParent;
      const x0 = head ? head.offsetLeft + over.offsetLeft - c.offsetLeft : 0,
        y0 = head ? head.offsetTop + over.offsetTop - c.offsetTop : 0;
      this.covered = head ? [{ x0, y0, x1: x0 + over.offsetWidth, y1: y0 + over.offsetHeight, name: true }] : [];
    }
    move(e) {
      const r = this.c.getBoundingClientRect();
      const x = ((e.clientX - r.left) * this.w) / (r.width || 1),
        y = ((e.clientY - r.top) * this.h) / (r.height || 1);
      let found = null;
      for (let i = this.hit.length - 1; i >= 0; i--) {
        const h = this.hit[i];
        if (x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1) {
          found = h;
          break;
        }
      }
      if ((found && found.rack) !== (this.hover && this.hover.rack)) {
        this.hover = found;
        this.dirty = true;
        this.onHover && this.onHover(found ? Object.assign({ x: e.clientX, y: e.clientY }, found) : null);
      } else if (found && this.onHover) this.onHover(Object.assign({ x: e.clientX, y: e.clientY }, found));
      this.c.style.cursor = found && this.onClick ? "pointer" : "default";
    }
    loop(now) {
      if (!this.alive) return;
      if (!this.c.isConnected) {
        this.destroy();
        return;
      }
      // a hidden view (the mission's while the map shows) has no size: drawing it would scale by a
      // negative number, and one throw used to end the loop, leaving the view blank when shown again
      // The LEDs and traffic move slowly, so 30 frames a second look the same as 60 at half the work (a phone's
      // battery, the page's scrolling). Standing still, it is drawn once a second (a theme change) or when something changed.
      const due = now - (this.last || 0) >= (still.matches && !this.dirty ? 1000 : 32);
      if (due && !document.hidden && this.seen && this.w > 40 && this.h > 40) {
        this.last = now;
        this.dirty = false;
        try {
          this.draw(still.matches ? 0.3 : (now - this.t0) / 1000);
        } catch (e) {
          console.error(e);
        }
      }
      requestAnimationFrame(this.loop);
    }
    layout() {
      // bounds of everything in iso space
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
      const add = (p) => {
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
      };
      for (const z of this.scene.zones) {
        add(iso(z.x, z.y));
        add(iso(z.x + z.w, z.y));
        add(iso(z.x, z.y + z.d));
        add(iso(z.x + z.w, z.y + z.d, 0));
        add(iso(z.x, z.y, RACK_H + 24));
        add(iso(z.x + z.w, z.y, RACK_H + 24));
        add({ x: iso(z.x, z.y + z.d).x, y: iso(z.x, z.y + z.d).y + 46 }); // the zone's name and sub under its corner
      }
      if (!isFinite(x0)) {
        x0 = -100;
        y0 = -50;
        x1 = 100;
        y1 = 50;
      }
      const pad = this.compact ? 14 : 24;
      const pl = this.padLeft(this.w);
      const aw = this.w - pl;
      const s = Math.min((aw - pad * 2) / (x1 - x0), (this.h - pad * 2) / (y1 - y0), this.compact ? 1.5 : 2.6);
      return { s, ox: pl + (aw - (x1 - x0) * s) / 2 - x0 * s, oy: (this.h - (y1 - y0) * s) / 2 - y0 * s };
    }
    draw(t) {
      const g = this.g;
      g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      g.clearRect(0, 0, this.w, this.h);
      const L = this.layout();
      const P = (gx, gy, z = 0) => {
        const p = iso(gx, gy, z);
        return { x: L.ox + p.x * L.s, y: L.oy + p.y * L.s };
      };
      this.hit = [];
      const zones = this.scene.zones.slice().sort((a, b) => a.x + a.y - (b.x + b.y));
      for (const z of zones) this.floor(g, P, z, L.s);
      this.links(g, P, t, L.s);
      const racks = [];
      for (const z of zones)
        z.racks.forEach((r, i) =>
          racks.push({ z, r, gx: z.x + 0.6 + (i % z.cols) * 1.25, gy: z.y + 0.6 + Math.floor(i / z.cols) * 1.5 }),
        );
      racks.sort((a, b) => a.gx + a.gy - (b.gx + b.gy));
      this.names = [];
      // on a phone five places leave no room for every name: there a rack tells its name when it is touched
      this.named = this.rackLabels && L.s >= SMALLEST_WITH_NAMES;
      for (const it of racks) this.rack(g, P, it, t, L.s);
      // the names last: drawn with its rack or floor, a name was covered by the racks in front of it
      // without the racks' names the picture is an overview: a zone's name stays under its corner, over racks if need be
      this.taken = this.rackLabels ? [...this.covered, ...this.hit.map((h) => ({ ...h.body, zone: h.zone }))] : [];
      for (const name of this.names) this.rackName(g, name, L.s);
      for (const z of zones) this.zoneLabel(g, P, z, L.s);
    }
    floor(g, P, z, s) {
      const ghost = z.ghost;
      const c = z.color;
      const pts = [P(z.x, z.y), P(z.x + z.w, z.y), P(z.x + z.w, z.y + z.d), P(z.x, z.y + z.d)];
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.closePath();
      g.fillStyle = hexA(c, ghost ? 0.03 : 0.08);
      g.fill();
      g.strokeStyle = hexA(c, ghost ? 0.18 : 0.55);
      g.lineWidth = 1;
      g.setLineDash(ghost ? [4, 4] : []);
      g.stroke();
      g.setLineDash([]);
      g.strokeStyle = hexA(c, ghost ? 0.04 : 0.1);
      for (let i = 1; i < z.w; i++) {
        const a = P(z.x + i, z.y),
          b = P(z.x + i, z.y + z.d);
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.stroke();
      }
      for (let j = 1; j < z.d; j++) {
        const a = P(z.x, z.y + j),
          b = P(z.x + z.w, z.y + j);
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.stroke();
      }
    }
    /** Text on a dark halo, so that it can be read over the floor's lines. */
    write(g, font, color, text, x, y) {
      g.font = font;
      g.textAlign = "left";
      g.lineJoin = "round";
      g.lineWidth = 3;
      g.strokeStyle = "rgba(16, 19, 27, .85)";
      g.strokeText(text, x, y);
      g.fillStyle = color;
      g.fillText(text, x, y);
    }
    /**
     * The first of these places where a text covers nothing, no rack and no other name; without one, the place among
     * the near ones where it covers the least.
     * @param {[number, number][]} near where its first line begins
     * @param {[number, number][]} far taken only when nothing is covered there
     * @param {{ w: number, line: number, h: number }} size
     * @param {object} own the zone it belongs to (its own racks matter less than others)
     */
    place(near, far, size, own) {
      const box = (/** @type {[number, number]} */ [x, y]) => ({
        x0: x,
        x1: x + size.w,
        y0: y - size.line,
        y1: y + size.h - size.line + 3,
      });
      const cost = (b) => {
        const out = Math.max(0, 2 - b.x0, b.x1 - this.w + 2) + Math.max(0, 2 - b.y0, b.y1 - this.h + 2);
        let sum = out * 1000;
        for (const o of this.taken) {
          const across = Math.min(b.x1 + 6, o.x1) - Math.max(b.x0 - 6, o.x0), // two names side by side stay two
            down = Math.min(b.y1, o.y1) - Math.max(b.y0, o.y0);
          if (across > 0 && down > 0) sum += across * down * (o.name ? 8 : o.zone === own ? 1 : 3);
        }
        return sum;
      };
      const costs = near.map((spot) => cost(box(spot))),
        least = Math.min(...costs);
      const best = (least && far.find((spot) => !cost(box(spot)))) || near[costs.indexOf(least)];
      return { x: best[0], y: best[1], box: { ...box(best), name: true } };
    }
    /** A rack's name. It ends under the middle of the rack's front: to the right stands the next rack, to the left nothing. */
    rackName(g, { text, zone, x, y, top, middle, ghost }, s) {
      const size = Math.max(9, 9 * s),
        font = `600 ${size}px "Segoe UI","Hiragino Sans",system-ui,sans-serif`;
      g.font = font;
      const w = g.measureText(text).width;
      const at = this.place(
        [
          [Math.max(2, x - (middle ? w / 2 : w)), y],
          [top.x - 4 * s, top.y - 4 * s], // over it, where something stands before it
          [top.x - w / 2, top.y - 4 * s],
        ],
        [],
        { w, line: size, h: size },
        zone,
      );
      this.write(g, font, ghost ? "rgba(165,167,172,.35)" : "#e2e3e5", text, at.x, at.y);
      // one shown only under the pointer moves no other name
      if (this.named) this.taken.push(at.box);
    }
    /** A zone's name, and what it is. */
    zoneLabel(g, P, z, s) {
      const big = `600 ${Math.max(10, 10.5 * s)}px "Segoe UI","Hiragino Sans","Noto Sans JP",system-ui,sans-serif`;
      const small = `${Math.max(9, 9 * s)}px "Segoe UI","Hiragino Sans",system-ui,sans-serif`;
      const line = Math.max(11, 12 * s),
        h = z.sub ? line * 2 : line;
      g.font = big;
      let w = g.measureText(z.label).width;
      if (z.sub) {
        g.font = small;
        w = Math.max(w, g.measureText(z.sub).width);
      }
      const left = P(z.x, z.y + z.d),
        front = P(z.x + z.w, z.y + z.d),
        right = P(z.x + z.w, z.y);
      const between = (p, q, part) => ({ x: p.x + (q.x - p.x) * part, y: p.y + (q.y - p.y) * part });
      /** Before the front-left edge, ending there. @returns {[number, number][]} */
      const before = (drop) =>
        [0.5, 0.35, 0.65, 0.2, 0.8, 1].map((part) => {
          const p = between(left, front, part);
          return [p.x - w - 4 * s, p.y + line * (0.9 + drop)];
        });
      /** @type {[number, number][]} */
      const beside = [0.3, 0.6, 0.9].map((part) => {
        const p = between(front, right, part);
        return [p.x + 6 * s, p.y + line];
      });
      /** @type {[number, number][]} */
      const above = [0.35, 0.6, 0.9].map((part) => {
        const p = P(z.x + z.w * part, z.y, RACK_H + 12);
        return [p.x + 8 * s, p.y - h + line];
      });
      const at = this.place(
        [
          [left.x + 4 * s, left.y + 14 * s], // under the floor's left corner
          [left.x + 4 * s, left.y + 14 * s + line], // or a little lower
          [left.x + 4 * s, left.y + 14 * s + line * 2],
          ...before(0),
          ...before(1),
          ...beside,
        ],
        [
          ...above,
          ...before(2),
          ...before(3),
          [left.x - 6 * s - w, left.y + line * 1.5 - h],
          [right.x + 6 * s, right.y + line / 2],
        ],
        { w, line, h },
        z,
      );
      this.taken.push(at.box);
      this.write(g, big, hexA(mix(z.color, "#ececed", 0.25), z.ghost ? 0.5 : 0.95), z.label, at.x, at.y);
      if (z.sub) this.write(g, small, hexA("#a3a5ab", z.ghost ? 0.45 : 0.8), z.sub, at.x, at.y + line);
    }
    links(g, P, t, s) {
      const zmap = Object.fromEntries(this.scene.zones.map((z) => [z.id, z]));
      for (const l of this.scene.links || []) {
        const a = zmap[l.from],
          b = zmap[l.to];
        if (!a || !b) continue;
        const pa = P(a.x + a.w / 2, a.y + a.d / 2),
          pb = P(b.x + b.w / 2, b.y + b.d / 2);
        g.strokeStyle = hexA(l.ghost ? "#5f6166" : "#8fb3ff", l.ghost ? 0.12 : 0.22);
        g.lineWidth = 1.2 * s;
        g.setLineDash([5 * s, 5 * s]);
        g.lineDashOffset = -t * 20;
        g.beginPath();
        g.moveTo(pa.x, pa.y);
        g.lineTo(pb.x, pb.y);
        g.stroke();
        g.setLineDash([]);
        if (l.active) {
          const col = l.ok === false ? STATE.bad : STATE.ok;
          for (let k = 0; k < 3; k++) {
            const u = (t * 0.9 + k / 3) % 1;
            const x = pa.x + (pb.x - pa.x) * u,
              y = pa.y + (pb.y - pa.y) * u;
            g.fillStyle = col;
            g.shadowColor = col;
            g.shadowBlur = 10;
            g.beginPath();
            g.arc(x, y, 2.6 * s, 0, Math.PI * 2);
            g.fill();
            g.shadowBlur = 0;
          }
        }
      }
    }
    rack(g, P, it, t, s) {
      const { z, r, gx, gy } = it;
      const ghost = r.state === "ghost" || z.ghost;
      const H = r.kind === "bucket" ? 34 : r.kind === "small" ? 44 : RACK_H;
      const base = ghost ? "#1c1d20" : mix("#1f2023", z.color, 0.14);
      const hov = this.hover && this.hover.rack === r;
      if (r.kind === "bucket") return this.bucket(g, P, it, t, s, H, ghost, hov);
      const c = [P(gx, gy), P(gx + F, gy), P(gx + F, gy + F), P(gx, gy + F)];
      const top = [P(gx, gy, H), P(gx + F, gy, H), P(gx + F, gy + F, H), P(gx, gy + F, H)];
      const poly = (pts, fill, stroke) => {
        g.beginPath();
        pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
        g.closePath();
        if (fill) {
          g.fillStyle = fill;
          g.fill();
        }
        if (stroke) {
          g.strokeStyle = stroke;
          g.lineWidth = 1;
          g.stroke();
        }
      };
      g.globalAlpha = ghost ? 0.35 : 1;
      // shadow
      poly(
        [
          P(gx + 0.08, gy + 0.08),
          P(gx + F + 0.18, gy + 0.08),
          P(gx + F + 0.18, gy + F + 0.18),
          P(gx + 0.08, gy + F + 0.18),
        ],
        "rgba(0,0,0,.28)",
      );
      const edge = hexA(hov ? "#ffffff" : z.color, ghost ? 0.25 : hov ? 0.9 : 0.45);
      poly([c[3], c[2], top[2], top[3]], mix(base, "#000000", 0.05), edge); // +y face (front-left)
      poly([c[1], c[2], top[2], top[1]], mix(base, "#000000", 0.35), edge); // +x face (front-right)
      poly(top, mix(base, "#ffffff", 0.12), edge);
      // unit slots on the front-left face
      const units = r.units || [];
      const n = Math.min(units.length, 8);
      const slotH = (H - 14) / 8;
      const face = (u, v) => P(gx + u * F, gy + F, v);
      for (let i = 0; i < 8; i++) {
        const v0 = 6 + i * slotH,
          v1 = v0 + slotH - 2;
        const u = units[i];
        poly(
          [face(0.08, v0), face(0.92, v0), face(0.92, v1), face(0.08, v1)],
          u ? hexA("#121315", ghost ? 0.4 : 0.85) : hexA("#121315", 0.35),
        );
        if (!u || i >= n) continue;
        const col = STATE[u.state] || STATE.off;
        const blink =
          u.state === "bad"
            ? 0.45 + 0.55 * Math.abs(Math.sin(t * 4 + i))
            : u.state === "warn"
              ? 0.6 + 0.4 * Math.abs(Math.sin(t * 2 + i))
              : 1;
        g.globalAlpha = (ghost ? 0.35 : 1) * blink;
        g.shadowColor = col;
        g.shadowBlur = ghost ? 0 : 8;
        poly([face(0.14, v0 + 1.5), face(0.3, v0 + 1.5), face(0.3, v1 - 1.5), face(0.14, v1 - 1.5)], col);
        g.shadowBlur = 0;
        g.globalAlpha = ghost ? 0.35 : 1;
        if (u.state !== "off") {
          const a = face(0.38, (v0 + v1) / 2),
            b = face(0.38 + 0.5 * (u.load ?? 0.6), (v0 + v1) / 2);
          g.strokeStyle = hexA(col, 0.4);
          g.lineWidth = Math.max(1, 1.4 * s);
          g.beginPath();
          g.moveTo(a.x, a.y);
          g.lineTo(b.x, b.y);
          g.stroke();
        }
      }
      if (units.length > 8) {
        const p = face(0.5, 4);
        g.fillStyle = "#a3a5ab";
        g.font = `${Math.max(8, 8 * s)}px system-ui`;
        g.textAlign = "center";
        g.fillText(`+${units.length - 8}`, p.x, p.y + 2);
      }
      // vents on the right face
      g.strokeStyle = hexA("#000000", 0.35);
      for (let i = 0; i < 6; i++) {
        const v = 10 + i * ((H - 20) / 6);
        const a = P(gx + F, gy + 0.15, v),
          b = P(gx + F, gy + F - 0.15, v);
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.stroke();
      }
      // beacon
      const bc = STATE[r.state] || STATE.off;
      const tc = P(gx + F / 2, gy + F / 2, H);
      const pulse =
        r.state === "bad"
          ? 0.4 + 0.6 * Math.abs(Math.sin(t * 5))
          : r.state === "warn"
            ? 0.55 + 0.45 * Math.abs(Math.sin(t * 2.4))
            : 1;
      g.globalAlpha = (ghost ? 0.3 : 1) * pulse;
      g.fillStyle = bc;
      g.shadowColor = bc;
      g.shadowBlur = ghost ? 0 : 14;
      g.beginPath();
      g.ellipse(tc.x, tc.y - 3 * s, 4.2 * s, 2.4 * s, 0, 0, Math.PI * 2);
      g.fill();
      g.shadowBlur = 0;
      g.globalAlpha = 1;
      // label
      const lp = P(gx + F / 2, gy + F, 0);
      if (this.named || hov) {
        const name = { text: short(r.label), zone: z, x: lp.x + 2 * s, y: lp.y + 13 * s, top: tc, ghost };
        this.names.push(name);
      }
      const xs = [c[0].x, c[1].x, c[2].x, c[3].x, top[0].x],
        ys = [top[0].y, top[1].y, c[2].y + 16 * s];
      this.hit.push({
        x0: Math.min(...xs) - 4,
        x1: Math.max(...xs) + 4,
        y0: Math.min(...ys) - 8,
        y1: Math.max(...ys),
        body: { x0: c[3].x, x1: c[1].x, y0: top[0].y, y1: c[2].y },
        rack: r,
        zone: z,
      });
    }
    bucket(g, P, it, t, s, H, ghost, hov) {
      const { z, r, gx, gy } = it;
      const cx = P(gx + F / 2, gy + F / 2);
      const rx = 15 * s,
        ry = 7.5 * s,
        h = H * s;
      const col = STATE[r.state] || STATE.off;
      g.globalAlpha = ghost ? 0.35 : 1;
      g.fillStyle = mix("#1f2023", z.color, 0.15);
      g.beginPath();
      g.ellipse(cx.x, cx.y, rx, ry, 0, 0, Math.PI);
      g.lineTo(cx.x - rx, cx.y - h);
      g.ellipse(cx.x, cx.y - h, rx, ry, 0, Math.PI, 0, true);
      g.closePath();
      g.fill();
      g.strokeStyle = hexA(hov ? "#ffffff" : z.color, 0.6);
      g.stroke();
      g.fillStyle = mix("#2a2b2f", z.color, 0.2);
      g.beginPath();
      g.ellipse(cx.x, cx.y - h, rx, ry, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      const pulse = r.state === "bad" ? 0.4 + 0.6 * Math.abs(Math.sin(t * 5)) : 1;
      g.globalAlpha = pulse;
      g.fillStyle = col;
      g.shadowColor = col;
      g.shadowBlur = 12;
      g.beginPath();
      g.ellipse(cx.x, cx.y - h, rx * 0.45, ry * 0.45, 0, 0, Math.PI * 2);
      g.fill();
      g.shadowBlur = 0;
      g.globalAlpha = 1;
      if (this.named || hov || !this.rackLabels)
        this.names.push({
          text: short(r.label),
          zone: z,
          x: cx.x,
          y: cx.y + ry + 11 * s,
          top: { x: cx.x, y: cx.y - h - ry },
          middle: true,
          ghost,
        });
      this.hit.push({
        x0: cx.x - rx - 4,
        x1: cx.x + rx + 4,
        y0: cx.y - h - ry - 4,
        y1: cx.y + ry + 14 * s,
        body: { x0: cx.x - rx, x1: cx.x + rx, y0: cx.y - h - ry, y1: cx.y + ry },
        rack: r,
        zone: z,
      });
    }
  }

  /* ------------------------------------------------------------ scene builders */
  function grid(zones) {
    // place zones left→right along the iso x axis in two rows
    let x = 0,
      y = 0,
      rowD = 0;
    zones.forEach((z, i) => {
      z.cols = z.cols || Math.max(1, Math.min(4, z.racks.length));
      const rows = Math.max(1, Math.ceil(z.racks.length / z.cols));
      z.w = z.w || Math.max(2, z.cols * 1.25 + 0.6);
      z.d = z.d || Math.max(2, rows * 1.5 + 0.5);
      if (i && i % 3 === 0) {
        x = 0;
        y += rowD + 1.4;
        rowD = 0;
      }
      z.x = x;
      z.y = y;
      x += z.w + 1.2;
      rowD = Math.max(rowD, z.d);
    });
    return zones;
  }

  function worst(states) {
    return states.includes("bad") ? "bad" : states.includes("warn") ? "warn" : states.length ? "ok" : "off";
  }

  function sceneFromWorld(w) {
    const zones = [],
      links = [];
    const now = w.now();
    const recent = w.traffic.filter((x) => now - x.at < 3500);
    const bast = { id: "bastion", label: IG.t("踏み台"), sub: "bastion", color: "#8fa3b8", racks: [] };
    for (const h of Object.values(w.hosts)) {
      const isNode = Object.values(w.clusters).some((c) => c.nodes.some((n) => n.host === h.name));
      if (isNode) continue;
      const svcs = Object.entries(h.services);
      const st = h.name === "bastion" ? "ok" : worst(svcs.map(([, s]) => (s === "active" ? "ok" : "bad")));
      bast.racks.push({
        label: h.name,
        kind: "small",
        state: st,
        units: svcs.map(([n, s]) => ({ label: n, state: s === "active" ? "ok" : "bad" })),
        info: [`IP ${h.ip}`, ...svcs.map(([n, s]) => `${n}: ${s}`), `disk ${h.diskPct()}%`],
      });
    }
    zones.push(bast);
    if (w.features.has("docker") && w.docker) {
      const cs = w.docker.containers;
      zones.push({
        id: "docker",
        label: IG.t("Docker ホスト"),
        sub: `${cs.filter((c) => c.status === "running").length}/${cs.length} running`,
        color: "#2496ed",
        racks: [
          {
            label: "docker-engine",
            state:
              worst(cs.map((c) => (c.status === "running" ? "ok" : c.meta.kind === "tool" ? "off" : "bad"))) === "off"
                ? "ok"
                : worst(cs.map((c) => (c.status === "running" ? "ok" : c.meta.kind === "tool" ? "ok" : "bad"))),
            units: cs.map((c) => ({
              label: c.name,
              state: c.status === "running" ? "ok" : c.meta.kind === "tool" ? "off" : "bad",
            })),
            info: cs.length
              ? cs.map(
                  (c) =>
                    `${c.name} (${c.imageRef}) ${c.status}${c.ports.length && c.status === "running" ? " :" + c.ports.map((p) => p.host).join(",") : ""}`,
                )
              : [IG.t("コンテナなし")],
          },
          {
            label: "images",
            kind: "small",
            state: "ok",
            units: w.docker.images.slice(0, 8).map((i) => ({ label: i.ref, state: "info", load: 0.3 })),
            info: w.docker.images
              .map((i) => i.ref)
              .slice(0, 10)
              .concat(w.docker.images.length ? [] : [IG.t("イメージなし")]),
          },
        ],
      });
      links.push({
        from: "bastion",
        to: "docker",
        active: recent.some((x) => x.target && x.target.kind === "container"),
        ok: !recent.some((x) => x.target && x.target.kind === "container" && !x.ok),
      });
    }
    for (const c of Object.values(w.clusters)) {
      const color = c.openshift ? "#e5484d" : c.flavor === "eks" ? "#f5a524" : "#4f7cf0";
      const racks = c.nodes.map((n) => {
        const ns = c.nodeState(n);
        const pods = c.pods.filter((p) => p.node === n.name);
        const units = pods.map((p) => ({
          label: `${p.ns}/${p.name}`,
          state: c.lampOf(p),
          status: c.podStatus(p).display,
        }));
        const state = !ns.ready
          ? "bad"
          : ns.diskPressure
            ? "bad"
            : n.cordoned
              ? "warn"
              : n.role === "control-plane"
                ? "info"
                : worst(units.map((u) => u.state)) === "off"
                  ? "ok"
                  : worst(units.map((u) => u.state));
        return {
          label: n.name.split(".")[0],
          state,
          units:
            n.role === "control-plane"
              ? [
                  { label: "etcd", state: "info" },
                  { label: "kube-apiserver", state: "info" },
                  { label: "scheduler", state: "info" },
                ]
              : units,
          info: [
            `${n.role} · ${ns.ready ? "Ready" : "NotReady"}${n.cordoned ? " · SchedulingDisabled" : ""}`,
            ns.diskPressure ? `⚠ DiskPressure (disk ${ns.diskPct}%)` : null,
            ...units.map((u) => `${u.label.split("/")[1]}  ${u.status}`),
          ].filter(Boolean),
        };
      });
      const pending = c.pods.filter((p) => !p.node);
      if (pending.length)
        racks.push({
          label: "Pending",
          kind: "small",
          state: "warn",
          units: pending.map((p) => ({ label: p.name, state: "warn" })),
          info: [IG.t("スケジュール待ちの Pod"), ...pending.map((p) => p.name)],
        });
      const ctx = w.context();
      zones.push({
        id: "cluster:" + c.name,
        label: c.name,
        sub: `${c.openshift ? "OpenShift" : c.flavor === "eks" ? "Amazon EKS" : "Kubernetes"}${ctx && ctx.cluster === c.name ? IG.t(" · 接続中") : IG.t(" · 未接続")}`,
        color,
        racks,
      });
      links.push({
        from: "bastion",
        to: "cluster:" + c.name,
        ghost: !(ctx && ctx.cluster === c.name),
        active: recent.some((x) => x.target && x.target.cluster === c.name),
        ok: !recent.some((x) => x.target && x.target.cluster === c.name && !x.ok),
      });
    }
    if (w.harbor && w.features.has("harbor")) {
      const ps = Object.values(w.harbor.projects).filter((p) => p.name !== "library" || Object.keys(p.repos).length);
      zones.push({
        id: "harbor",
        label: "Harbor",
        sub: w.harbor.host,
        color: "#4cae4c",
        racks: ps.length
          ? ps.map((p) => {
              const arts = Object.entries(p.repos).flatMap(([r, tags]) =>
                Object.values(tags).map((tg) => ({
                  label: `${r}:${tg.tag}`,
                  state: !tg.scan ? "off" : tg.scan.critical ? "bad" : tg.scan.high ? "warn" : "ok",
                  scan: tg.scan,
                })),
              );
              return {
                label: p.name,
                state: worst(arts.map((a) => a.state)) === "off" ? "ok" : worst(arts.map((a) => a.state)),
                units: arts,
                info: [
                  `${p.public ? "public" : "private"}${p.preventVul ? IG.t(` · 脆弱性ブロック >= {0}`, { 0: p.preventVul }) : ""}`,
                  ...arts.map(
                    (a) => `${a.label}  ${a.scan ? `C${a.scan.critical}/H${a.scan.high}` : IG.t("未スキャン")}`,
                  ),
                ],
              };
            })
          : [{ label: IG.t("(プロジェクトなし)"), state: "off", units: [], info: ["harbor project create <name>"] }],
      });
      links.push({ from: "bastion", to: "harbor", active: recent.some((x) => x.target && x.target.kind === "harbor") });
    }
    if (w.aws && w.features.has("aws")) {
      const A = w.aws;
      const racks = A.instances.map((i) => {
        const sgs = i.sgIds.map((id) => A.sgs[id]).filter(Boolean);
        const world22 = sgs.some((s) =>
          s.ingress.some((r) => r.from <= 22 && r.to >= 22 && r.cidrs.includes("0.0.0.0/0")),
        );
        const units = i.listen.map((p) => {
          const open = sgs.some((s) => s.ingress.some((r) => r.from <= p && r.to >= p));
          return { label: `tcp/${p}`, state: p === 22 && world22 ? "bad" : open ? "ok" : "off" };
        });
        return {
          label: i.name,
          state: i.state !== "running" ? "off" : world22 ? "warn" : "ok",
          units,
          info: [
            `${i.id} · ${i.type} · ${i.state}`,
            i.publicIp ? `public ${i.publicIp}` : IG.t("public IP なし"),
            ...sgs.flatMap((s) =>
              s.ingress.map(
                (r) => `${s.name}: ${r.proto}/${r.from}${r.to !== r.from ? "-" + r.to : ""} ← ${r.cidrs.join(", ")}`,
              ),
            ),
          ],
        };
      });
      for (const b of Object.values(A.buckets))
        racks.push({
          label: b.name.replace(/^corelab-/, ""),
          kind: "bucket",
          state: A.bucketPublic(b) ? "bad" : "ok",
          info: [
            `s3://${b.name}`,
            A.bucketPublic(b) ? IG.t("⚠ 公開状態（誰でも読める）") : IG.t("Block Public Access / 非公開"),
            `${Object.keys(b.objects).length} objects`,
          ],
        });
      if (Object.keys(A.eks).length && !Object.values(w.clusters).some((c) => c.flavor === "eks"))
        racks.push({ label: "EKS", kind: "small", state: "info", units: [] });
      zones.push({
        id: "aws",
        label: "AWS ap-northeast-1",
        sub: `account ${A.account}`,
        color: "#f5a524",
        racks: racks.length ? racks : [{ label: IG.t("(リソースなし)"), state: "off", units: [] }],
      });
      links.push({
        from: "bastion",
        to: "aws",
        active: recent.some((x) => x.target && (x.target.kind === "ec2" || x.target.kind === "s3")),
        ok: !recent.some((x) => x.target && (x.target.kind === "ec2" || x.target.kind === "s3") && !x.ok),
      });
    }
    return { zones: grid(zones), links };
  }

  // Home screen: one zone per track; one rack per mission, lit when cleared.
  function sceneFromProgress(progress) {
    const zones = [
      {
        id: "core",
        label: "CoreLab",
        sub: "NOC",
        color: "#e08a55",
        racks: [
          {
            label: IG.t("あなた"),
            kind: "small",
            state: "ok",
            units: [{ label: "operator", state: "ok" }],
            info: [progress.rank().cur.name, `XP ${progress.data.xp}`],
          },
        ],
      },
    ];
    const links = [];
    for (const t of IG.tracks) {
      const ms = IG.missionsOf(t.id);
      const done = ms.filter((m) => progress.cleared(m.id)).length;
      zones.push({
        id: t.id,
        label: t.name,
        sub: IG.t(`{0}/{1} 稼働`, { 0: done, 1: ms.length }),
        color: t.color,
        cols: Math.min(3, ms.length),
        racks: ms.map((m) => {
          const st = progress.stars(m.id);
          return {
            label: `#${m.order} ${m.title.length > 7 ? m.title.slice(0, 6) + "…" : m.title}`,
            title: m.title,
            mission: m.id,
            state: st ? "ok" : progress.reached(m) ? "warn" : "ghost",
            units: st
              ? Array.from({ length: 2 + st * 2 }, (_, i) => ({
                  label: "",
                  state: i < st * 2 ? "ok" : "info",
                  load: 0.3 + ((i * 37) % 60) / 100,
                }))
              : [],
            info: [
              m.summary,
              st ? IG.t(`{0}{1} クリア済み`, { 0: "★".repeat(st), 1: "☆".repeat(3 - st) }) : IG.t("▶ 挑戦できます"),
            ],
          };
        }),
      });
      links.push({ from: "core", to: t.id, ghost: done === 0, active: done > 0, ok: true });
    }
    return { zones: grid(zones), links };
  }

  IG.DC = { View, sceneFromWorld, sceneFromProgress, STATE };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
