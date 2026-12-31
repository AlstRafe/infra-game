/* Options that a command does not have: the words and the exit code of the GNU tools. Which options exist was asked of
 * the real programs (coreutils 9, grep 3.11): "w:" takes a value, "I::" may have one, digits are the short form of a number (head -5). */
(function (IG) {
  "use strict";
  /** @type {Record<string, [string, string]>} */
  const KNOWN = {
    ls: [
      "abcdfghiklmnopqrstuvw:xABCDFGHI:LNQRST:UXZ1",
      "all almost-all author block-size: classify color context dereference dereference-command-line dereference-command-line-symlink-to-dir directory dired escape file-type format: full-time group-directories-first hide: hide-control-chars human-readable hyperlink ignore: ignore-backups indicator-style: inode kibibytes literal no-group numeric-uid-gid quote-name quoting-style: recursive reverse show-control-chars si size sort: tabsize: time: time-style: width: zero",
    ],
    wc: ["clmwL", "bytes chars files0-from: lines max-line-length words"],
    head: ["c:n:qvz0123456789", "bytes: lines: quiet silent verbose zero-terminated"],
    tail: [
      "bc:fln:qs:vzF0123456789",
      "bytes: follow lines: max-unchanged-stats: pid quiet retry silent sleep-interval: verbose zero-terminated",
    ],
    sort: [
      "bcdfghik:mno:rst:uy:zCMRS:T:V",
      "batch-size: buffer-size: check compress-program: debug dictionary-order field-separator: files0-from: general-numeric-sort human-numeric-sort ignore-case ignore-leading-blanks ignore-nonprinting key: merge month-sort numeric-sort output: parallel: random-sort random-source: reverse sort: stable temporary-directory: unique version-sort zero-terminated",
    ],
    uniq: [
      "cdf:is:uw:zD0123456789",
      "all-repeated check-chars: count group ignore-case repeated skip-chars: skip-fields: unique zero-terminated",
    ],
    cut: [
      "b:c:d:f:nsz",
      "bytes: characters: complement delimiter: fields: only-delimited output-delimiter: zero-terminated",
    ],
    tr: ["cdstAC", "complement delete squeeze-repeats truncate-set1"],
    tee: ["aip", "append ignore-interrupts output-error"],
    df: [
      "ahiklmt:vx:B:F:HPT",
      "all block-size: exclude-type: human-readable inodes local no-sync output portability print-type si sync total type:",
    ],
    nl: [
      "b:d:f:h:i:l:n:ps:v:w:",
      "body-numbering: footer-numbering: header-numbering: join-blank-lines: line-increment: no-renumber number-format: number-separator: number-width: section-delimiter: starting-line-number:",
    ],
    tac: ["brs:", "before regex separator:"],
    paste: ["d:sz", "delimiters: serial zero-terminated"],
    join: ["a:e:ij:o:t:v:z1:2:", "check-order header ignore-case nocheck-order zero-terminated"],
    comm: ["z123", "check-order nocheck-order output-delimiter: total zero-terminated"],
    split: [
      "a:b:del:n:t:uxC:0123456789",
      "additional-suffix: bytes: elide-empty-files filter: hex-suffixes line-bytes: lines: number: numeric-suffixes separator: suffix-length: unbuffered verbose",
    ],
    shuf: ["ei:n:o:rz", "echo head-count: input-range: output: random-source: repeat zero-terminated"],
    fold: ["bsw:0123456789", "bytes spaces width:"],
    od: [
      "abcdefhij:lost:vw::xA:BDFHILN:OS:X",
      "address-radix: endian: format: output-duplicates read-bytes: skip-bytes: strings traditional width",
    ],
    md5sum: ["bctwz", "binary check ignore-missing quiet status strict tag text warn zero"],
    base64: ["diw:", "decode ignore-garbage wrap:"],
    nproc: ["", "all ignore:"],
    uname: [
      "aimnoprsv",
      "all hardware-platform kernel-name kernel-release kernel-version machine nodename operating-system processor",
    ],
    whoami: ["", ""],
    id: ["agnruzGZ", "context group groups name real user zero"],
    groups: ["", ""],
    who: [
      "abdlmpqrstuwHT",
      "all boot count dead heading login lookup mesg message process runlevel short time users writable",
    ],
    sleep: ["", ""],
    seq: ["f:s:w0123456789", "equal-width format: separator:"],
    date: ["d:f:r:s:uI::R", "date: debug file: iso-8601 reference: resolution rfc-3339: rfc-email set: universal utc"],
    grep: [
      "abcd:e:f:hilm:noqrsuvwxyzA:B:C:D:EFGHILPRTUVX:Z0123456789",
      "after-context: basic-regexp before-context: binary binary-files: byte-offset color colour context: count dereference-recursive devices: directories: exclude: exclude-dir: exclude-from: extended-regexp file: files-with-matches files-without-match fixed-strings group-separator: ignore-case include: initial-tab invert-match label: line-buffered line-number line-regexp max-count: no-filename no-group-separator no-ignore-case no-messages null null-data only-matching perl-regexp quiet recursive regexp: silent text with-filename word-regexp",
    ],
    install: [
      "bcdg:m:o:pst:vCDS:TZ",
      "backup compare context debug directory group: mode: no-target-directory owner: preserve-context preserve-timestamps strip strip-program: suffix: target-directory: verbose",
    ],
    timeout: ["k:s:v", "foreground kill-after: preserve-status signal: verbose"],
  };
  for (const n of ["sha1sum", "sha256sum", "sha512sum"]) KNOWN[n] = KNOWN.md5sum;
  const CODE = { ls: 2, sort: 2, grep: 2, timeout: 125 };
  const FIRST = new Set(["timeout"]); // what follows the first word belongs to another command
  const LONG = {}; // name → [[long option, takes a value]], made when it is needed

  /* getopt_long(3), for programs that are written here. short: "hs:L::", a : after the letters that take a value; two
   * where it may be left out and stands right behind the letter; long: a
   * name for one of the letters ({ shell: "s" }), or an option of its own ({ stdin: "" }, with a value ":", with one that may
   * be left out "?"). posix: what follows the first word belongs to that word. Returns {f, pos, said (every option as it
   * was given: [[key, value] …])}, or {bad} with what the program says after its name. */
  IG.getopt = function (argv, short, long = /** @type {Record<string, string>} */ ({}), { posix = false } = {}) {
    /** @type {any} */
    const f = {};
    const pos = [];
    const said = [];
    /** How the letter at a place of `short` takes a value: "" not at all, ":" always, "?" it may */
    const value1 = (at) => (short[at + 1] !== ":" ? "" : short[at + 2] === ":" ? "?" : ":");
    for (let i = 0; i < argv.length; i++) {
      const a = String(argv[i]);
      if (a === "--") {
        pos.push(...argv.slice(i + 1));
        break;
      }
      if (a.startsWith("--")) {
        const [, word, value] = /^--([^=]*)(?:=([^]*))?$/.exec(a) || [];
        const names = Object.keys(long);
        const hits = names.includes(word) ? [word] : names.filter((n) => n.startsWith(word));
        if (!hits.length) return { bad: `unrecognized option '${a}'` };
        if (new Set(hits.map((n) => (/^\w/.test(long[n]) ? long[n] : n))).size > 1)
          return { bad: `option '${a}' is ambiguous; possibilities: ${hits.map((n) => `'--${n}'`).join(" ")}` };
        const [name] = hits;
        const key = /^\w/.test(long[name]) ? long[name] : name;
        const kind = key === name ? long[name] : value1(short.indexOf(key));
        const takes = kind === ":";
        if (!takes && value !== undefined && kind !== "?")
          return { bad: `option '--${name}' doesn't allow an argument` };
        if (takes && value === undefined && i + 1 >= argv.length)
          return { bad: `option '--${name}' requires an argument` };
        f[key] = !takes ? (value ?? true) : value === undefined ? String(argv[++i]) : value;
        said.push([key, f[key]]);
      } else if (/^-./.test(a)) {
        for (let j = 1; j < a.length; j++) {
          const at = a[j] === ":" ? -1 : short.indexOf(a[j]);
          if (at < 0) return { bad: `invalid option -- '${a[j]}'` };
          if (!value1(at)) {
            f[a[j]] = f[a[j]] ? f[a[j]] + 1 : 1; // how often: sudo -ll
            said.push([a[j], true]);
            continue;
          }
          if (value1(at) === "?") {
            f[a[j]] = a.slice(j + 1) || true;
            said.push([a[j], f[a[j]]]);
            break;
          }
          if (j + 1 === a.length && i + 1 >= argv.length) return { bad: `option requires an argument -- '${a[j]}'` };
          f[a[j]] = a.slice(j + 1) || String(argv[++i]);
          said.push([a[j], f[a[j]]]);
          break;
        }
      } else if (posix) {
        pos.push(...argv.slice(i));
        break;
      } else pos.push(a);
    }
    return { f, pos, said };
  };

  /** What a command says about an option that it does not have, or null. */
  IG.badOption = (name, args) => {
    if (!Object.hasOwn(KNOWN, name)) return null;
    const [short, long] = KNOWN[name];
    const more =
      name === "grep"
        ? "Usage: grep [OPTION]... PATTERNS [FILE]...\nTry 'grep --help' for more information."
        : `Try '${name} --help' for more information.`;
    const no = (text) => ({ stdout: "", stderr: `${name}: ${text}\n${more}\n`, code: CODE[name] || 1 });
    const longs = (LONG[name] =
      LONG[name] ||
      long
        .split(" ")
        .map((x) => [x.replace(":", ""), x.endsWith(":")])
        .concat([
          ["help", false],
          ["version", false],
        ]));
    for (let i = 0; i < args.length; i++) {
      const a = String(args[i]);
      if (a === "--") return null;
      if (a.startsWith("--")) {
        const [, word, value] = /^--([^=]*)(=[\s\S]*)?$/.exec(a);
        const hit = longs.find((x) => x[0] === word) || longs.find((x) => x[0].startsWith(word));
        if (!hit) return no(`unrecognized option '${a}'`);
        if (hit[1] && value === undefined && ++i >= args.length) return no(`option '--${hit[0]}' requires an argument`);
      } else if (a.startsWith("-") && a !== "-") {
        for (let j = 1; j < a.length; j++) {
          const at = short.indexOf(a[j]);
          if (at < 0 || a[j] === ":") return no(`invalid option -- '${a[j]}'`);
          if (short[at + 1] !== ":") continue;
          if (short[at + 2] === ":") break; // the value is optional: date -Iseconds
          if (j === a.length - 1 && ++i >= args.length) return no(`option requires an argument -- '${a[j]}'`);
          break;
        }
      } else if (FIRST.has(name)) return null;
    }
    return null;
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
