/* Programs that ask questions (passwd, adduser, aws configure). They are written as generators: a question is
 * `const name = yield { ask: "Name: " }` (hidden: true for a password), and the answer is what was typed, or null when
 * the input has ended. What the generator returns is the end of the program: { stdout, stderr, code }. */
(function (IG) {
  "use strict";
  /**
   * @param {any} ctx
   * @param {string} name shown as the title of the terminal while it asks
   * @param {Generator<any, any, any>} talk
   * @param {{interrupt?: () => any}} [o] interrupt: what Ctrl+C leaves behind
   */
  IG.dialog = function (ctx, name, talk, { interrupt = () => ({ code: 130 }) } = {}) {
    const said = { stdout: "", stderr: "" };
    const add = (r) => {
      said.stdout += r.stdout || "";
      said.stderr += r.stderr || "";
    };
    /** Up to the next question, or to the end: {ask, hidden} or {code}. */
    const go = (answer) => {
      for (;;) {
        const { value, done } = talk.next(answer);
        const v = typeof value === "string" ? { stdout: value } : value || {};
        if (done) {
          add(v);
          return { code: v.code || 0 };
        }
        if (v.ask !== undefined) return v;
        add(v); // a program says something in between
        answer = undefined;
      }
    };
    const { stdin } = ctx.io;
    if (!stdin || !stdin.tty) {
      // echo secret | passwd --stdin, printf 'a\nb\n' | adduser bob: the lines answer one question each
      const lines = (ctx.stdin || "").split("\n");
      if (lines[lines.length - 1] === "") lines.pop();
      let at = go(undefined);
      while (at.ask !== undefined) {
        said[at.to || "stdout"] += at.ask;
        at = go(lines.length ? lines.shift() : null);
      }
      return { ...said, code: at.code };
    }
    let now = go(undefined);
    if (now.ask === undefined) return { ...said, code: now.code };
    const answer = (typed) => {
      Object.assign(said, { stdout: "", stderr: "" });
      now = go(typed);
      repl.hidden = !!now.hidden;
      return { out: said.stdout, err: said.stderr, code: now.code || 0, done: now.ask === undefined };
    };
    const repl = {
      name,
      secret: true, // what is typed is no command: it does not go into the history
      hidden: !!now.hidden,
      prompt: () => now.ask,
      line: (raw) => answer(raw),
      eof: () => answer(null),
      stop: () => {
        const r = interrupt();
        return { out: r.stdout || "", err: r.stderr || "", code: r.code, done: true };
      },
    };
    ctx.shell.repl = repl;
    return { ...said, code: 0 };
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
