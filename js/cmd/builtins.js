/* The builtins of bash that work on the shell itself: variables and arrays (declare, local, export, readonly, unset,
 * set, shopt), what is read (read, mapfile, getopts) and what happens when something ends (trap). */
(function (IG) {
  "use strict";
  const B = IG.bash;
  const BUILTINS = IG.shellBuiltins;
  const ok = (sh, io, text) => {
    sh.writeTo(io, 1, text);
    return 0;
  };
  const er = (sh, io, text, code = 1) => {
    sh.writeTo(io, 2, sh.inWords(text.endsWith("\n") ? text : text + "\n"));
    return code;
  };
  const isName = (s) => /^[A-Za-z_]\w*$/.test(s);

  /* ================================================================ declare and its relatives */
  const USAGE = {
    declare: "declare [-aAfFgiIlnrtux] [-p] [name[=value] ...]",
    typeset: "typeset [-aAfFgiIlnrtux] [-p] name[=value] ...",
    local: "local [option] name[=value] ...",
    readonly: "readonly [-aAf] [name[=value] ...] or readonly -p",
    export: "export [-fn] [name[=value] ...] or export -p",
    unset: "unset [-f] [-v] [-n] [name ...]",
    mapfile: "mapfile [-d delim] [-n count] [-O origin] [-s count] [-t] [-u fd] [-C callback] [-c quantum] [array]",
    readarray: "readarray [-d delim] [-n count] [-O origin] [-s count] [-t] [-u fd] [-C callback] [-c quantum] [array]",
    getopts: "getopts optstring name [arg ...]",
    trap: "trap [-lp] [[arg] signal_spec ...]",
    shopt: "shopt [-pqsu] [-o] [optname ...]",
  };
  const usage = (sh, io, name, opt) =>
    er(sh, io, `bash: ${name}: ${opt}: invalid option\n${name}: usage: ${USAGE[name]}`, 2);

  /** The options before the names: {on, off: letters, names, at: the place of the first name}, or {bad}. */
  function letters(a, known) {
    let on = "";
    let off = "";
    let i = 0;
    for (; i < a.length && /^[-+]./.test(a[i]); i++) {
      if (a[i] === "--") {
        i++;
        break;
      }
      for (const c of a[i].slice(1)) {
        if (!known.includes(c)) return { bad: a[i][0] + c, on, off, at: i, names: [] };
        if (a[i][0] === "-") on += c;
        else off += c;
      }
    }
    return { bad: "", on, off, at: i, names: a.slice(i) };
  }
  const functionText = (sh, name) => B.printed(sh.funcs[name], name);
  /** All variables, with their attributes. */
  const allNames = (/** @type {any} */ sh) =>
    [...new Set([...Object.keys(sh.vars), ...Object.keys(sh.arrays), ...sh.exported])].sort();

  /* name=value of declare, local, readonly and export. o: {local: the variables of the function that runs, on, off} */
  function declareOne(sh, io, cmd, word, items, o) {
    const left = B.assignment(word);
    const name = left ? left.name : word.replace(/\[.*$/s, "");
    if (!isName(name)) return er(sh, io, `bash: ${cmd}: \`${word}': not a valid identifier`);
    const { on, off, scope } = o;
    const has = (c) => on.includes(c);
    if (scope && !(name in scope)) {
      if (sh.readonly.has(name)) return er(sh, io, `bash: ${cmd}: ${name}: readonly variable`);
      scope[name] = sh.keep(name);
      const inherits = has("x") || sh.exported.has(name);
      sh.forget(name);
      if (inherits) sh.exported.add(name);
    }
    if (sh.readonly.has(name) && (left || off.includes("r")))
      return er(sh, io, `bash: ${cmd}: ${name}: readonly variable`);
    const old = sh.arrays[name];
    if (has("A") && old && !(old instanceof Map))
      return er(sh, io, `bash: ${cmd}: ${name}: cannot convert indexed to associative array`);
    if (has("a") && old instanceof Map)
      return er(sh, io, `bash: ${cmd}: ${name}: cannot convert associative to indexed array`);
    if ((off.includes("a") || off.includes("A")) && old)
      return er(sh, io, `bash: ${cmd}: ${name}: cannot destroy array variables in this way`);
    // the attributes come first: declare -i n=1+2
    let attrs = sh.attrs[name] || "";
    for (const c of "Aailnu") if (has(c) && !attrs.includes(c)) attrs += c;
    if (has("l")) attrs = attrs.replace("u", "");
    if (has("u")) attrs = attrs.replace("l", "");
    for (const c of off) attrs = attrs.replace(c, "");
    if (attrs || sh.special(name) === undefined) sh.attrs[name] = attrs;
    else delete sh.attrs[name];
    if (attrs.includes("n") && left) {
      if (!/^[A-Za-z_]\w*(\[.*\])?$/s.test(left.value))
        return er(sh, io, `bash: ${cmd}: \`${left.value}': invalid variable name for name reference`);
      sh.vars[name] = left.value;
      return 0;
    }
    if ((has("a") || has("A")) && !sh.arrays[name]) {
      const was = sh.vars[name];
      sh.arraySet(name, has("A") ? new Map(was === undefined ? [] : [["0", was]]) : was === undefined ? [] : [was]);
    }
    if (left) {
      // declare -a "z=(x y)" is read as a list as well
      const quoted = !items && (attrs.includes("a") || attrs.includes("A")) && /^\((.*)\)$/s.exec(left.value);
      const array = items || (quoted ? sh.parse(`_=${left.value}`).items[0].node.assigns[0].array : undefined);
      sh.interp.assign({ ...left, array });
      if (sh.opts.xtrace && /^(export|readonly)$/.test(cmd)) sh.interp.trace(io, `${name}=${B.shellWord(left.value)}`);
    }
    if (has("x")) sh.exported.add(name);
    if (off.includes("x")) sh.exported.delete(name);
    if (has("r")) sh.readonly.add(name);
    return 0;
  }
  function declares(cmd) {
    return (a, io, sh) => {
      const known = cmd === "readonly" ? "aAfp" : cmd === "export" ? "fnp" : "aAfFgiIlnrtuxp";
      const o = letters(a, known);
      if (o.bad) return usage(sh, io, cmd, o.bad);
      const { names } = o;
      const scopes = sh.localStack;
      const inFunction = scopes.length > 0;
      if (cmd === "local" && !inFunction) return er(sh, io, "bash: local: can only be used in a function");
      const has = (c) => o.on.includes(c);
      if (has("f") || has("F")) {
        // functions
        if (cmd === "export") return names.reduce((code, n) => (sh.funcs[n] ? (sh.exportedFuncs.add(n), code) : er(sh, io, `bash: export: ${n}: not a function`)), 0); // prettier-ignore
        if (!names.length) {
          const all = Object.keys(sh.funcs).sort();
          return ok(sh, io, all.map((n) => (has("F") ? `declare -f ${n}\n` : functionText(sh, n))).join(""));
        }
        let code = 0;
        for (const n of names) {
          if (!sh.funcs[n]) code = 1;
          else if (cmd === "readonly" || has("r")) (sh.readonlyFuncs || (sh.readonlyFuncs = new Set())).add(n);
          else ok(sh, io, has("F") ? n + "\n" : functionText(sh, n));
        }
        return code;
      }
      if (!names.length || has("p")) {
        const wanted = names.length ? names : allNames(sh);
        let code = 0;
        for (const n of wanted) {
          const line = sh.declared(n);
          if (!line) {
            code = er(sh, io, `bash: ${cmd}: ${n}: not found`);
            continue;
          }
          const attrs = /^declare -(\S+)/.exec(line)[1];
          const need = (cmd === "export" ? "x" : cmd === "readonly" ? "r" : "") + o.on.replace(/[pgI]/g, "");
          if (names.length || [...need].every((c) => attrs.includes(c))) {
            if (cmd === "local" && !(n in scopes[scopes.length - 1])) continue;
            const plain = !names.length && !has("p") && (cmd === "declare" || cmd === "typeset") && !need;
            ok(sh, io, plain ? sh.setLine(n) : line + "\n");
          }
        }
        if (!names.length && !has("p") && /^(declare|typeset)$/.test(cmd) && !o.on)
          ok(sh, io, Object.keys(sh.funcs).sort().map((n) => functionText(sh, n)).join("")); // prettier-ignore
        return code;
      }
      const makesLocal = cmd === "local" || (/^(declare|typeset)$/.test(cmd) && inFunction && !has("g"));
      const how = {
        on: (cmd === "readonly" ? "r" : cmd === "export" && !has("n") ? "x" : "") + (cmd === "export" ? "" : o.on),
        off: (cmd === "export" && has("n") ? "x" : "") + o.off,
        scope: makesLocal ? scopes[scopes.length - 1] : null,
      };
      let code = 0;
      names.forEach((w, k) => {
        try {
          // the list of a=(x y) came apart from the words; the words begin with the name of the command
          code = declareOne(sh, io, cmd, w, io.lists && io.lists[o.at + k + 1], how) || code;
        } catch (e) {
          if (!(e instanceof B.Fault)) throw e;
          code = er(sh, io, `bash: ${e.message}`);
        }
      });
      return code;
    };
  }
  for (const cmd of ["declare", "typeset", "local", "readonly", "export"]) BUILTINS[cmd] = declares(cmd);

  BUILTINS.unset = (a, io, sh) => {
    const o = letters(a, "fvn");
    if (o.bad) return usage(sh, io, "unset", o.bad);
    let code = 0;
    for (const w of o.names) {
      const m = /^([A-Za-z_]\w*)\[(.*)\]$/s.exec(w);
      const name = m ? m[1] : w;
      if (o.on.includes("f")) {
        delete sh.funcs[w];
        continue;
      }
      if (sh.readonly.has(name)) {
        code = er(sh, io, `bash: unset: ${name}: cannot unset: readonly variable`);
        continue;
      }
      if (m && m[2] !== "@" && m[2] !== "*") {
        const arr = sh.arrayGet(name);
        try {
          if (arr instanceof Map) {
            const next = new Map(arr);
            next.delete(sh.interp.key(m[2]));
            sh.arraySet(name, next);
          } else if (sh.arrays[name]) {
            const next = arr.slice();
            delete next[sh.interp.index(name, m[2], arr)];
            while (next.length && !(next.length - 1 in next)) next.length--;
            sh.arraySet(name, next);
          } else if (arr.length) sh.forget(name);
        } catch (e) {
          if (!(e instanceof B.Fault)) throw e;
          code = er(sh, io, `bash: unset: ${e.message}`);
        }
        continue;
      }
      if (sh.special(name) !== undefined || name in sh.attrs || name in sh.arrays) {
        const attrs = sh.attrs[name] || "";
        if (attrs.includes("n") && !o.on.includes("n")) {
          const to = sh.vars[name];
          if (to) BUILTINS.unset([to], io, sh);
          continue;
        }
        // in a function the name stays a local one, without a value
        const local = sh.localStack.length && name in sh.localStack[sh.localStack.length - 1];
        sh.forget(name);
        if (local) sh.attrs[name] = "";
      } else if (!o.on.includes("v")) delete sh.funcs[name];
    }
    return code;
  };

  /* ================================================================ set and shopt */
  const SET = {
    a: "allexport",
    B: "braceexpand",
    e: "errexit",
    E: "errtrace",
    T: "functrace",
    h: "hashall",
    H: "histexpand",
    k: "keyword",
    m: "monitor",
    C: "noclobber",
    n: "noexec",
    f: "noglob",
    t: "onecmd",
    u: "nounset",
    P: "physical",
    v: "verbose",
    x: "xtrace",
    b: "notify",
    p: "privileged",
  };
  const NAMED = [...Object.values(SET), "emacs", "history", "ignoreeof", "interactive-comments", "nolog", "pipefail", "posix", "vi"].sort(); // prettier-ignore
  /** Is an option of `set -o` on? Some are, without anybody asking. */
  const isOn = (sh, o) =>
    sh.opts[o] !== undefined
      ? !!sh.opts[o]
      : ["braceexpand", "hashall", "interactive-comments"].includes(o) ||
        (sh.interactive && ["emacs", "histexpand", "history", "monitor"].includes(o));
  BUILTINS.set = (a, io, sh) => {
    if (!a.length)
      return ok(sh, io, allNames(sh).map((n) => sh.setLine(n)).join("") + Object.keys(sh.funcs).sort().map((n) => functionText(sh, n)).join("")); // prettier-ignore
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (x === "--" || !/^[-+]./.test(x)) {
        if (x === "-") Object.assign(sh.opts, { xtrace: false, verbose: false });
        const rest = a.slice(x === "--" || x === "-" ? i + 1 : i);
        if (x !== "-" || rest.length) sh.posStack[sh.posStack.length - 1] = rest;
        return 0;
      }
      const on = x[0] === "-";
      for (const c of x.slice(1)) {
        if (c === "o") {
          const name = a[i + 1];
          if (name === undefined || /^[-+]/.test(name))
            return ok(
              sh,
              io,
              NAMED.map((o) =>
                on ? `${o.padEnd(15)}\t${isOn(sh, o) ? "on" : "off"}\n` : `set ${isOn(sh, o) ? "-" : "+"}o ${o}\n`,
              ).join(""),
            );
          i++;
          if (!NAMED.includes(name)) return er(sh, io, `bash: set: ${name}: invalid option name`, 2);
          sh.opts[name] = on;
        } else if (SET[c]) sh.opts[SET[c]] = on;
        else
          return er(
            sh,
            io,
            `bash: set: ${x[0]}${c}: invalid option\nset: usage: set [-abefhkmnptuvxBCHP] [-o option-name] [--] [arg ...]`,
            2,
          );
      }
    }
    return 0;
  };
  const SHOPT =
    "autocd assoc_expand_once cdable_vars cdspell checkhash checkjobs checkwinsize cmdhist compat31 compat32 compat40 compat41 compat42 compat43 compat44 complete_fullquote direxpand dirspell dotglob execfail expand_aliases extdebug extglob extquote failglob force_fignore globasciiranges globstar gnu_errfmt histappend histreedit histverify hostcomplete huponexit inherit_errexit interactive_comments lastpipe lithist localvar_inherit localvar_unset login_shell mailwarn no_empty_cmd_completion nocaseglob nocasematch nullglob progcomp progcomp_alias promptvars restricted_shell shift_verbose sourcepath xpg_echo".split(
      " ",
    );
  const SHOPT_ON =
    "checkwinsize cmdhist complete_fullquote extquote force_fignore globasciiranges hostcomplete interactive_comments progcomp promptvars sourcepath".split(
      " ",
    );
  BUILTINS.shopt = (a, io, sh) => {
    const o = letters(a, "pqsuo");
    if (o.bad) return usage(sh, io, "shopt", o.bad);
    const has = (c) => o.on.includes(c);
    const known = has("o") ? NAMED : SHOPT;
    const now = (n) =>
      has("o")
        ? isOn(sh, n)
        : sh.opts[n] !== undefined
          ? !!sh.opts[n]
          : SHOPT_ON.includes(n) || (sh.interactive && ["expand_aliases", "histappend", "login_shell"].includes(n));
    const line = (n) =>
      has("p")
        ? has("o")
          ? `set ${now(n) ? "-" : "+"}o ${n}\n`
          : `shopt ${now(n) ? "-s" : "-u"} ${n}\n`
        : `${n.padEnd(15)}\t${now(n) ? "on" : "off"}\n`;
    const bad = (n) => er(sh, io, `bash: shopt: ${n}: invalid ${has("o") ? "option" : "shell option"} name`);
    if (has("s") || has("u")) {
      if (has("s") && has("u")) return er(sh, io, "bash: shopt: cannot set and unset shell options simultaneously");
      if (!o.names.length)
        return ok(
          sh,
          io,
          known
            .filter((n) => now(n) === has("s"))
            .map(line)
            .join(""),
        );
      return o.names.reduce((code, n) => {
        if (!known.includes(n)) return bad(n);
        sh.opts[n] = has("s");
        return code;
      }, 0);
    }
    let code = 0;
    for (const n of o.names.length ? o.names : known) {
      if (!known.includes(n)) {
        code = bad(n);
        continue;
      }
      if (o.names.length && !now(n)) code = 1;
      if (!has("q")) ok(sh, io, line(n));
    }
    return code;
  };

  /* ================================================================ trap */
  const SIGNALS =
    "HUP INT QUIT ILL TRAP ABRT BUS FPE KILL USR1 SEGV USR2 PIPE ALRM TERM STKFLT CHLD CONT STOP TSTP TTIN TTOU URG XCPU XFSZ VTALRM PROF WINCH IO PWR SYS".split(
      " ",
    );
  const REAL_TIME = Array.from({ length: 31 }, (_, k) => {
    const n = 34 + k;
    return [n, n <= 49 ? `RTMIN${n > 34 ? "+" + (n - 34) : ""}` : `RTMAX${n < 64 ? "-" + (64 - n) : ""}`];
  });
  const ALL = [...SIGNALS.map((s, k) => [k + 1, s]), ...REAL_TIME];
  /** "TERM" for TERM, SIGTERM, sigterm and 15; EXIT for 0. "" when there is none like that. */
  function signalName(word) {
    if (/^\d+$/.test(word)) {
      const found = ALL.find(([n]) => n === Number(word));
      return Number(word) === 0 ? "EXIT" : found ? String(found[1]) : "";
    }
    const up = word.toUpperCase().replace(/^SIG/, "");
    if (["EXIT", "ERR", "DEBUG", "RETURN"].includes(up)) return up;
    return ALL.some(([, s]) => s === up) ? up : "";
  }
  /** What `trap -l` and `kill -l` print. */
  const signalList = () =>
    ALL.map(
      ([n, s], k) => `${String(n).padStart(2)}) SIG${s}${k % 5 === 4 || k === ALL.length - 1 ? "\n" : "\t"}`,
    ).join("");
  IG.signals = { name: signalName, list: signalList, number: (s) => (ALL.find((x) => x[1] === s) || [0])[0] };
  BUILTINS.trap = (a, io, sh) => {
    const o = letters(a[0] === "-" ? [] : a, "lp");
    if (o.bad) return usage(sh, io, "trap", o.bad);
    if (o.on.includes("l")) return ok(sh, io, signalList());
    const names = a[0] === "-" ? a : o.names;
    const shown = (n) => `trap -- ${B.ansiQuoted && /[\n\t]/.test(sh.shownTraps()[n]) ? B.ansiQuoted(sh.shownTraps()[n]) : `'${sh.shownTraps()[n].replace(/'/g, "'\\''")}'`} ${["EXIT", "ERR", "DEBUG", "RETURN"].includes(n) ? n : "SIG" + n}\n`; // prettier-ignore
    const order = ["EXIT", ...ALL.map(([, s]) => String(s)), "DEBUG", "ERR", "RETURN"];
    if (o.on.includes("p") || !names.length) {
      const wanted = names.length ? names.map(signalName) : order;
      return ok(sh, io, wanted.filter((n) => sh.shownTraps()[n] !== undefined).map(shown).join("")); // prettier-ignore
    }
    // `trap SIGNAL` and `trap - SIGNAL` take a trap away
    const alone = names.length === 1 || (/^\d+$/.test(names[0]) && signalName(names[0]) !== "");
    const todo = alone ? "-" : names[0];
    let code = 0;
    if (alone && !signalName(names[0])) return er(sh, io, `trap: usage: ${USAGE.trap}`, 2);
    sh.ownTraps();
    for (const w of alone ? names : names.slice(1)) {
      const n = signalName(w);
      if (!n) {
        code = er(sh, io, `bash: trap: ${w}: invalid signal specification`);
        continue;
      }
      if (todo === "-") delete sh.traps[n];
      else sh.traps[n] = todo;
    }
    return code;
  };

  /* ================================================================ getopts */
  BUILTINS.getopts = (a, io, sh) => {
    if (a.length < 2) return er(sh, io, `getopts: usage: ${USAGE.getopts}`, 2);
    const [spec, name, ...given] = a;
    const args = given.length ? given : sh.positional();
    const quiet = spec[0] === ":";
    const at = Number(sh.special("OPTIND") || 1) || 1;
    // the letter after the one that was read last: -abc
    const inside = sh.optAt && sh.optAt.ind === at ? sh.optAt.k : 1;
    const set = (n, v) => {
      if (v === undefined) sh.forget(n);
      else sh.setVar(n, v);
    };
    const done = (ind, k) => {
      sh.vars.OPTIND = String(ind);
      sh.optAt = { ind, k };
    };
    const word = args[at - 1];
    if (word === undefined || word[0] !== "-" || word === "-" || word === "--") {
      done(word === "--" ? at + 1 : at, 1);
      set(name, "?");
      set("OPTARG", undefined);
      return 1;
    }
    const c = word[inside];
    const k = c === ":" ? -1 : spec.indexOf(c, quiet ? 1 : 0);
    const more = word.length > inside + 1;
    const silent = quiet || sh.special("OPTERR") === "0";
    const who = sh.special("0");
    if (k < 0) {
      if (more) done(at, inside + 1);
      else done(at + 1, 1);
      set(name, "?");
      set("OPTARG", quiet ? c : undefined);
      if (!silent) sh.writeTo(io, 2, `${who}: illegal option -- ${c}\n`);
      return 0;
    }
    if (spec[k + 1] !== ":") {
      if (more) done(at, inside + 1);
      else done(at + 1, 1);
      set(name, c);
      set("OPTARG", undefined);
      return 0;
    }
    const value = more ? word.slice(inside + 1) : args[at];
    done(at + (more || value === undefined ? 1 : 2), 1);
    if (value === undefined) {
      set(name, quiet ? ":" : "?");
      set("OPTARG", quiet ? c : undefined);
      if (!silent) sh.writeTo(io, 2, `${who}: option requires an argument -- ${c}\n`);
      return 0;
    }
    set(name, c);
    set("OPTARG", value);
    return 0;
  };

  /* ================================================================ read, mapfile */
  /** The input of a command, or number `fd` (read -u 3). */
  const inputOf = (io, fd) => (fd ? (io.fd[fd] || {}).in : io.stdin);
  /* The words of a line for `read`: the last name gets the rest. taken[i]: this letter had a \ before it. */
  function readWords(line, taken, ifs, n) {
    const soft = (i) => i < line.length && !taken[i] && " \t\n".includes(line[i]) && ifs.includes(line[i]);
    const hard = (i) => i < line.length && !taken[i] && !" \t\n".includes(line[i]) && ifs.includes(line[i]);
    const out = [];
    let i = 0;
    while (soft(i)) i++;
    while (i < line.length && out.length < n - 1) {
      const from = i;
      while (i < line.length && !soft(i) && !hard(i)) i++;
      out.push(line.slice(from, i));
      while (soft(i)) i++;
      if (hard(i)) {
        i++;
        while (soft(i)) i++;
      }
    }
    if (i < line.length) {
      let end = line.length;
      while (end > i && soft(end - 1)) end--;
      // "a:" for the last name: one sign at the end goes when it is the only one
      if (end > i && hard(end - 1)) {
        let seen = 0;
        for (let k = i; k < end; k++) if (hard(k)) seen++;
        if (seen === 1) {
          end--;
          while (end > i && soft(end - 1)) end--;
        }
      }
      out.push(line.slice(i, end));
    }
    return out;
  }
  BUILTINS.read = function* (a, io, sh) {
    const f = IG.readOptions(a);
    if (f.bad) {
      const why = f.bad[1] ? "option requires an argument" : "invalid option";
      const how =
        "read [-ers] [-a array] [-d delim] [-i text] [-n nchars] [-N nchars] [-p prompt] [-t timeout] [-u fd] [name ...]";
      return er(sh, io, `bash: read: -${f.bad[0]}: ${why}\nread: usage: ${how}`, 2);
    }
    const { names, p: prompt = "" } = f;
    const delim = f.d === undefined ? "\n" : f.d[0] || "\0";
    const nchars = Number(f.n || f.N || 0);
    const odd = [...names, ...(f.a ? [f.a] : [])].find((n) => !/^[A-Za-z_]\w*(\[.*\])?$/s.test(n));
    if (odd) return er(sh, io, `bash: read: \`${odd}': not a valid identifier`, 1);
    const fd = Number(f.u || 0);
    const s = inputOf(io, fd);
    if (fd && !s) return er(sh, io, `bash: read: ${f.u}: invalid file descriptor: Bad file descriptor`);
    if (f.t !== undefined && !/^(\d+(\.\d*)?|\.\d+)$/.test(f.t))
      return er(sh, io, `bash: read: ${f.t}: invalid timeout specification`);
    const until = f.t === undefined ? Infinity : sh.time() + Number(f.t) * 1000;
    if (until <= sh.time()) return s && !s.tty && s.pos < s.data.length ? 0 : 1; // -t 0: is there something to read?
    let late = false;
    let line = "";
    const taken = []; // the letters after a \
    let eof = true;
    for (let asked = false; ;) {
      if (s && s.tty && s.pos >= s.data.length) {
        // the terminal: a line at a time, and one more after a \ at its end
        const typed = yield* sh.ask(io, asked ? sh.special("PS2") || "" : prompt, {
          hidden: !!f.s,
          to: 2,
          name: "read",
          within: until - sh.time(),
        });
        late = typed === false;
        if (typeof typed !== "string") break;
        Object.assign(s, { data: typed + "\n", pos: 0 });
        asked = true;
      }
      if (!s || s.pos >= s.data.length) break;
      const c = s.data[s.pos++];
      if (!f.N && c === delim) {
        eof = false;
        break;
      }
      if (c === "\\" && !f.r && s.pos < s.data.length) {
        const next = s.data[s.pos++];
        if (next !== "\n") {
          taken[line.length] = true;
          line += next;
        }
      } else if (c !== "\0") line += c;
      if (nchars && line.length >= nchars) {
        eof = false;
        if (s.tty) s.pos = s.data.length; // the Enter behind the letter
        break;
      }
    }
    const ifs = f.N ? "" : (sh.special("IFS") ?? " \t\n");
    try {
      if (f.a) sh.arraySet(f.a, readWords(line, taken, ifs, Infinity));
      else if (!names.length) sh.setVar("REPLY", line);
      else {
        const words = names.length === 1 && !ifs ? [line] : readWords(line, taken, ifs, names.length);
        names.forEach((n, k) => {
          const left = B.assignment(`${n}=`);
          sh.interp.assign({ ...left, value: words[k] ?? "" });
        });
      }
    } catch (e) {
      if (!(e instanceof B.Fault)) throw e;
      return er(sh, io, `bash: ${e.message}`);
    }
    return late ? 142 : eof ? 1 : 0;
  };
  BUILTINS.mapfile = BUILTINS.readarray = (a, io, sh) => {
    const f = {};
    let i = 0;
    for (; i < a.length && /^-./.test(a[i]); i++) {
      const c = a[i][1];
      if (c === "t") f.t = true;
      else if ("dnOsuCc".includes(c)) f[c] = a[i].slice(2) || a[++i];
      else return usage(sh, io, "mapfile", `-${c}`);
    }
    const name = a[i] || "MAPFILE";
    if (!isName(name)) return er(sh, io, `bash: mapfile: \`${name}': not a valid identifier`);
    const s = inputOf(io, Number(f.u || 0));
    const text = s ? s.data.slice(s.pos) : "";
    const delim = f.d === undefined ? "\n" : f.d[0] || "\0";
    const lines = [];
    let at = 0;
    const skip = Number(f.s || 0);
    const most = Number(f.n || 0) || Infinity;
    for (let n = 0; at < text.length && lines.length < most; n++) {
      const e = text.indexOf(delim, at);
      const end = e < 0 ? text.length : e + 1;
      if (n >= skip) lines.push(text.slice(at, f.t && e >= 0 ? e : end));
      at = end;
    }
    if (s) s.pos += at;
    const from = Number(f.O || 0);
    const next = f.O === undefined ? [] : sh.arrayGet(name).slice();
    lines.forEach((l, k) => (next[from + k] = l));
    sh.arraySet(name, next);
    if (f.C) lines.forEach((l, k) => (k + 1) % Number(f.c || 5000) === 0 && sh.runArgv([...IG.shellWords(f.C), String(from + k), l])); // prettier-ignore
    return 0;
  };

  /* ================================================================ the rest */
  BUILTINS.caller = (a, io, sh) => {
    const n = a[0] === undefined ? 0 : Number(a[0]);
    const call = sh.calls[sh.calls.length - 1 - n];
    if (!call) return a.length || !sh.where ? 1 : ok(sh, io, "0 NULL\n");
    const outer = sh.calls[sh.calls.length - 2 - n];
    return ok(sh, io, `${call.line} ${a[0] === undefined ? "" : (outer ? outer.name : "main") + " "}${call.from}\n`);
  };
  /* ================================================================ pushd, popd, dirs */
  USAGE.dirs = "dirs [-clpv] [+N] [-N]";
  USAGE.pushd = "pushd [-n] [+N | -N | dir]";
  USAGE.popd = "popd [-n] [+N | -N]";
  /** +1 counts from the left, -0 from the right; undefined: that is no place in the stack. */
  const placeIn = (all, word) => {
    const n = Number(word.slice(1));
    const k = word[0] === "+" ? n : all.length - 1 - n;
    return k >= 0 && k < all.length ? k : undefined;
  };
  const stackOf = (sh) => [sh.cwd, ...sh.dirStack];
  /** The first of `all` is where the shell goes, the others are the stack. */
  function goTo(name, all, io, sh) {
    if (all[0] !== sh.cwd) {
      const said = { text: "" };
      const code = BUILTINS.cd([all[0]], { fd: { 1: { null: true }, 2: { buf: said } } }, sh);
      sh.writeTo(io, 2, said.text.replace(/\bcd: /, `${name}: `));
      if (code) return code;
    }
    sh.dirStack = all.slice(1);
    return BUILTINS.dirs([], io, sh);
  }
  BUILTINS.dirs = (a, io, sh) => {
    const all = stackOf(sh);
    const flags = a.filter((x) => /^-[clpv]+$/.test(x)).join("");
    const word = a.find((x) => !/^-[clpv]+$/.test(x));
    if (word !== undefined && !/^[-+]\d+$/.test(word))
      return er(sh, io, `bash: dirs: ${word}: invalid ${word[0] === "-" ? "number" : "option"}\ndirs: usage: ${USAGE.dirs}`, 2); // prettier-ignore
    if (flags.includes("c")) {
      sh.dirStack = [];
      return 0;
    }
    const home = sh.special("HOME") || "";
    const short = (d) => (!flags.includes("l") && home.length > 1 && (d === home || d.startsWith(home + "/")) ? "~" + d.slice(home.length) : d); // prettier-ignore
    const v = flags.includes("v");
    const row = (d, k) => (v ? `${String(k).padStart(2)}  ` : "") + short(d);
    if (word !== undefined) {
      const k = placeIn(all, word);
      if (k === undefined) return er(sh, io, `bash: dirs: ${word}: directory stack index out of range`);
      return ok(sh, io, row(all[k], k) + "\n");
    }
    return ok(sh, io, all.map(row).join(v || flags.includes("p") ? "\n" : " ") + "\n");
  };
  BUILTINS.pushd = (a, io, sh) => {
    const stays = a.includes("-n");
    const [word, more] = a.filter((x) => x !== "-n" && x !== "--");
    const all = stackOf(sh);
    if (more !== undefined) return er(sh, io, "bash: pushd: too many arguments");
    if (word === undefined)
      return all.length < 2 ? er(sh, io, "bash: pushd: no other directory") : goTo("pushd", [all[1], all[0], ...all.slice(2)], io, sh); // prettier-ignore
    if (/^[-+]\d+$/.test(word)) {
      const k = placeIn(all, word);
      if (k === undefined) return er(sh, io, `bash: pushd: ${word}: directory stack index out of range`);
      return goTo("pushd", [...all.slice(k), ...all.slice(0, k)], io, sh);
    }
    if (/^-./.test(word)) return usage(sh, io, "pushd", word);
    if (stays) {
      sh.dirStack.unshift(word);
      return BUILTINS.dirs([], io, sh);
    }
    return goTo("pushd", [word === "-" ? sh.frame.prev : sh.resolve(word), ...all], io, sh);
  };
  BUILTINS.popd = (a, io, sh) => {
    const stays = a.includes("-n");
    const word = a.find((x) => x !== "-n" && x !== "--");
    const all = stackOf(sh);
    if (word !== undefined && !/^[-+]\d+$/.test(word))
      return er(sh, io, `bash: popd: ${word}: invalid argument\npopd: usage: ${USAGE.popd}`, 2);
    if (all.length < 2) return er(sh, io, "bash: popd: directory stack empty");
    const k = word === undefined ? (stays ? 1 : 0) : placeIn(all, word);
    if (k === undefined) return er(sh, io, `bash: popd: ${word}: directory stack index out of range`);
    all.splice(k, 1);
    return goTo("popd", all, io, sh);
  };

  /* ================================================================ umask, hash, kill */
  /** u=rwx,g=rx,o= */
  const lettersOf = (mask) =>
    ["u", "g", "o"].map((who, k) => `${who}=${"rwx".split("").filter((_, j) => !((mask >> (6 - 3 * k)) & (4 >> j))).join("")}`).join(","); // prettier-ignore
  BUILTINS.umask = (a, io, sh) => {
    const now = sh.mask();
    const word = a.find((x) => !/^-[Sp]+$/.test(x));
    const has = (c) => a.some((x) => /^-[Sp]+$/.test(x) && x.includes(c));
    const shown = (mask) => (has("S") ? lettersOf(mask) : String(mask.toString(8)).padStart(4, "0"));
    if (word === undefined) return ok(sh, io, `${has("p") ? `umask ${has("S") ? "-S " : ""}` : ""}${shown(now)}\n`);
    if (/^\d/.test(word)) {
      if (!/^[0-7]{1,4}$/.test(word)) return er(sh, io, `bash: umask: ${word}: octal number out of range`);
      sh.umask = parseInt(word, 8) & 0o777;
    } else {
      // what may be done: u=rwx,g+r,o-w
      let may = ~now & 0o777;
      for (const part of word.split(",")) {
        const m = /^([ugoa]*)([-+=])([rwx]*)$/.exec(part);
        if (!m) {
          const odd = /^[ugoa]*/.exec(part)[0].length;
          const sign = part[odd] ?? "";
          return er(sh, io, /[-+=]/.test(sign) ? `bash: umask: \`${/^[-+=][rwx]*(.?)/.exec(part.slice(odd))[1]}': invalid symbolic mode character` : `bash: umask: \`${sign}': invalid symbolic mode operator`); // prettier-ignore
        }
        const bits = (/r/.test(m[3]) ? 4 : 0) | (/w/.test(m[3]) ? 2 : 0) | (/x/.test(m[3]) ? 1 : 0);
        for (const [who, at] of [
          ["u", 6],
          ["g", 3],
          ["o", 0],
        ]) {
          // prettier-ignore
          if (m[1] && !m[1].includes("a") && !m[1].includes(String(who))) continue;
          const own = bits << Number(at);
          may = m[2] === "+" ? may | own : m[2] === "-" ? may & ~own : (may & ~(7 << Number(at))) | own;
        }
      }
      sh.umask = ~may & 0o777;
    }
    return has("S") ? ok(sh, io, shown(sh.umask) + "\n") : 0;
  };
  BUILTINS.hash = (a, io, sh) => {
    const names = a.filter((x) => !x.startsWith("-"));
    const shows = a.some((x) => /^-\w*t/.test(x));
    if (!a.length) return ok(sh, io, "hash: hash table empty\n");
    let code = 0;
    for (const n of names) {
      const w = sh.which(n);
      if (!w && !(BUILTINS[n] && !shows)) code = er(sh, io, `bash: hash: ${n}: not found`);
      else if (shows) ok(sh, io, `${names.length > 1 ? n + "\t" : ""}${w.path}\n`);
    }
    return code;
  };
  /** kill -l 9, and kill $$: the shell itself gets the signal, and the commands of its trap run. */
  const kill = BUILTINS.kill;
  BUILTINS.kill = (a, io, sh) => {
    if (/^-[lL]$/.test(a[0] || "")) {
      if (a.length === 1) return ok(sh, io, signalList());
      let code = 0;
      for (const w of a.slice(1)) {
        const n = signalName(/^\d+$/.test(w) && Number(w) > 128 ? String(Number(w) - 128) : w);
        if (!n) code = er(sh, io, `bash: kill: ${w}: invalid signal specification`);
        else ok(sh, io, `${/^\d+$/.test(w) ? n : IG.signals.number(n)}\n`);
      }
      return code;
    }
    const own = sh.special("$");
    if (a[a.length - 1] !== own || a.length > 3) return kill(a, io, sh);
    const word = a.length === 1 ? "TERM" : a.length === 3 ? a[1] : a[0].replace(/^-/, "");
    const n = signalName(word);
    if (!n) return er(sh, io, `bash: kill: ${word}: invalid signal specification`);
    const number = IG.signals.number(n);
    if (n === "EXIT" || ["CHLD", "CONT", "URG", "WINCH"].includes(n) || sh.traps[n] === "") return 0;
    if (sh.traps[n] && !["KILL", "STOP"].includes(n)) {
      sh.interp.trapped(n, io, 0);
      return 0;
    }
    if (sh.interactive && ["TERM", "QUIT", "TSTP", "TTIN", "TTOU"].includes(n)) return 0; // a shell with a terminal goes on
    if (n === "KILL") delete sh.traps.EXIT;
    throw Object.assign(new B.Flow("exit", 0, 128 + number), { signal: true });
  };
  BUILTINS.enable = (a, io, sh) => {
    const names = a.filter((x) => !x.startsWith("-"));
    const lost = names.filter((n) => !BUILTINS[n]);
    for (const n of lost) er(sh, io, `bash: enable: ${n}: not a shell builtin`);
    if (!names.length) ok(sh, io, Object.keys(BUILTINS).sort().map((n) => `enable ${n}\n`).join("")); // prettier-ignore
    return lost.length ? 1 : 0;
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
