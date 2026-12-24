/* 当番（#/shift）: 決めた時間のあいだ、障害（ミッション）を 1 件ずつ鳴らす。何を鳴らすか、残り時間、
 * 結果の数え方だけをここに置く（DOM-free。画面は js/ui/duty.js）。クリアの記録と XP は、ふだんのミッションと同じ。 */
(function (IG) {
  "use strict";
  IG.SHIFT_MINUTES = [15, 30, 60];

  /* The missions a shift can ring: those of the chosen tracks the player has come to, or all of them. */
  IG.shiftPool = (progress, tracks, all) =>
    IG.missions.filter((m) => !m.sandbox && tracks.includes(m.track) && (all || progress.reached(m)));

  class Shift {
    constructor({ minutes, pool, rnd = Math.random, now = IG.clock.now() }) {
      this.minutes = minutes;
      this.pool = pool.map((m) => m.id);
      this.rnd = rnd;
      this.startedAt = now;
      this.endsAt = now + minutes * 60e3;
      this.bag = []; // every mission of the pool rings once before any rings again
      this.current = null;
      this.done = [];
      this.handedOver = null; // left unsolved at the end
    }
    left(now = IG.clock.now()) {
      return Math.max(0, Math.ceil((this.endsAt - now) / 1000));
    }
    over(now) {
      return this.left(now) === 0;
    }
    /* The next incident's mission id; never the one just solved, unless there is no other. */
    next() {
      if (!this.bag.length) {
        this.bag = this.pool.slice();
        for (let i = this.bag.length - 1; i > 0; i--) {
          const j = Math.floor(this.rnd() * (i + 1));
          [this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]];
        }
        if (this.bag.length > 1 && this.bag[this.bag.length - 1] === this.current)
          this.bag.unshift(/** @type {string} */ (this.bag.pop()));
      }
      this.current = this.bag.pop() || null;
      return this.current;
    }
    /* A solved incident goes into the log. */
    solved(session) {
      const { m, result } = session;
      if (m.id !== this.current || !result) return;
      this.done.push({
        id: m.id,
        title: m.title,
        time: result.time,
        par: m.par,
        hints: result.hints,
        gaveUp: !!session.gaveUp,
      });
    }
    end() {
      const last = this.done[this.done.length - 1];
      this.handedOver = this.current && !(last && last.id === this.current) ? this.current : null;
      this.ended = true;
      return this.summary();
    }
    summary() {
      const own = this.done.filter((d) => !d.gaveUp);
      return {
        fixed: own.length,
        onTime: own.filter((d) => d.time <= d.par).length,
        mean: own.length ? Math.round(own.reduce((n, d) => n + d.time, 0) / own.length) : 0,
        hints: this.done.reduce((n, d) => n + d.hints, 0),
      };
    }
  }
  IG.Shift = Shift;

  /* The best shift of each length, kept with the progress: more incidents, then the quicker mean.
   * → whether this one is the new best. */
  IG.Progress.prototype.recordShift = function (minutes, sum) {
    const all = (this.data.shifts = this.data.shifts || {});
    const best = all[minutes];
    const better =
      sum.fixed > 0 && (!best || sum.fixed > best.fixed || (sum.fixed === best.fixed && sum.mean < best.mean));
    if (better) all[minutes] = { fixed: sum.fixed, mean: sum.mean };
    // when a shift last ended with something fixed: the skills check's plan ticks its task by it
    if (sum.fixed > 0) all[minutes].last = Date.now();
    this.save();
    return better;
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
