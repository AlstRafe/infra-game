/* gzip, bzip2, xz, zstd, zip and unzip. A compressed file holds a mark and the text itself; what it takes on the disk is
 * counted (sim/deflate.js). What the tools say is theirs: gzip 1.10, bzip2 1.0.8, xz 5.2, zstd 1.4, Zip 3.0, UnZip 6.00. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const { VFS } = IG;
  const result = (code = 0) => ({ stdout: "", stderr: "", code });
  const typed = (ctx) => !!(ctx.io.stdin && ctx.io.stdin.tty);
  const shows = (ctx) => !!(ctx.io.fd && ctx.io.fd[1] && ctx.io.fd[1].term);
  const own = (fs, p) => fs.real(p, false) || p;

  /* ================================================================ what is in a compressed file */
  const MARK = { gzip: "\x1f\x8bSIMGZ\n", xz: "\xfd7zXZSIM\n", bzip2: "BZhSIM\n", zstd: "\x28\xb5\x2f\xfdSIM\n" };
  const ZIP = "PK\x03\x04SIM\n";
  const TAR = "SIMTAR\n";
  IG.compressMarks = MARK;
  /** Which tool made this: "gzip", "xz", "bzip2", "zstd" or "". */
  const kindOf = (content) => Object.keys(MARK).find((k) => content.startsWith(MARK[k])) || "";
  IG.compressedBy = kindOf;

  /* The bytes of a file as far as the lab has them, and how many times that makes the whole. size: what the file is said
   * to take, when it holds less than that. */
  function bytesOf(content, size) {
    let bytes;
    if (content.startsWith(TAR)) bytes = tarBytes(JSON.parse(content.slice(TAR.length)));
    else if (/^[\x00-\xff]*$/.test(content) && /[\x00-\x08]/.test(content))
      bytes = Uint8Array.from(content, (c) => c.charCodeAt(0)); // prettier-ignore
    else bytes = new TextEncoder().encode(content);
    const whole = size ?? bytes.length;
    if (!bytes.length && whole) bytes = new Uint8Array(Math.min(whole, 1 << 18)); // only zeros
    if (bytes.length > 1 << 20) bytes = bytes.subarray(0, 1 << 20);
    return { bytes, times: bytes.length ? whole / bytes.length : 1, whole };
  }
  /** How many bytes a tool makes of this text. level: 1 to 9. */
  function squeezedSize(tool, content, size, level = 6, name = "") {
    const { bytes, times, whole } = bytesOf(content, size);
    const flat = IG.deflated(bytes, level) * times;
    // the other three are not counted, they are guessed from what deflate does
    const long = Math.min(0.28, Math.max(0, Math.log10(whole / 2000) * 0.11));
    if (tool === "xz") return Math.ceil((flat * (0.93 - long) + 60) / 4) * 4;
    if (tool === "bzip2") return Math.round(flat * (0.92 - long * 0.9) + 38);
    if (tool === "zstd") return Math.round(flat * (0.98 - long * 0.25) + 9);
    return Math.round(flat) + 18 + (name ? name.length + 1 : 0);
  }
  IG.squeezedSize = squeezedSize;
  const SIZES = new WeakMap(); // node → [content, size]
  /** What a compressed file or an archive takes, when nothing was written down about it; else undefined. */
  IG.packedSize = (node) => {
    const { content } = node;
    if (!/^[\x1f\xfdB\x28SP]/.test(content)) return undefined;
    const kind = kindOf(content);
    if (!kind && !content.startsWith(TAR) && !content.startsWith(ZIP)) return undefined;
    const known = SIZES.get(node);
    if (known && known[0] === content) return known[1];
    const size = kind
      ? squeezedSize(kind, content.slice(MARK[kind].length))
      : content.startsWith(TAR)
        ? tarBytes(JSON.parse(content.slice(TAR.length)), true)
        : zipSize(JSON.parse(content.slice(ZIP.length)));
    SIZES.set(node, [content, size]);
    return size;
  };

  /* ---------------- a tar archive: {path, type, content, size, target, mode, owner, group, uid, gid, mtime} */
  const held = (e) => (e.type === "f" ? (e.size ?? new TextEncoder().encode(e.content || "").length) : 0);
  /** The archive as GNU tar writes it; counted: only how long it is. */
  function tarBytes(entries, counted = false) {
    const round = (n, to) => Math.ceil(n / to) * to;
    const long = (e) => (e.path.length > 100 ? 512 + round(e.path.length + 1, 512) : 0) + (e.target && e.target.length > 100 ? 512 + round(e.target.length + 1, 512) : 0); // prettier-ignore
    const size = round(entries.reduce((n, e) => n + 512 + long(e) + round(held(e), 512), 0) + 1024, 10240);
    if (counted) return size;
    const all = new Uint8Array(Math.min(size, 1 << 21));
    const enc = new TextEncoder();
    let at = 0;
    for (const e of entries) {
      if (at + 512 > all.length) break;
      const oct = (n, w) => Math.floor(n).toString(8).padStart(w, "0");
      const head = `${e.path.slice(0, 100).padEnd(100, "\0")}${oct(e.mode & 0o7777, 7)}\0${oct(e.uid || 0, 7)}\0${oct(e.gid || 0, 7)}\0${oct(held(e), 11)}\0${oct((e.mtime || 0) / 1000, 11)}\x000014321\0 ${e.type === "d" ? 5 : e.type === "l" ? 2 : 0}${(e.target || "").slice(0, 100).padEnd(100, "\0")}ustar  \0${String(e.owner || "root").padEnd(32, "\0")}${e.group || "root"}`; // prettier-ignore
      all.set(enc.encode(head).subarray(0, all.length - at), at);
      at += 512 + long(e);
      if (at < all.length && e.type === "f") all.set(enc.encode(e.content || "").subarray(0, all.length - at), at);
      at += round(held(e), 512);
    }
    return all;
  }
  IG.archives = {
    TAR,
    /** What a tar archive holds, compressed or not: a list of entries, or null. */
    read(content) {
      let raw = String(content || "");
      const kind = kindOf(raw);
      if (kind) raw = raw.slice(MARK[kind].length);
      return raw.startsWith(TAR) ? JSON.parse(raw.slice(TAR.length)) : null;
    },
    write: (entries) => TAR + JSON.stringify(entries),
    size: (entries) => tarBytes(entries, true),
    held,
  };

  /* ================================================================ gzip, bzip2, xz, zstd */
  const SHORT = { gzip: "ab:cdfhklLmMnNqrS:tvVZ123456789", bzip2: "123456789zdcfktvqshLV", xz: "0123456789zdtlcfkS:F:C:eM:T:qQvhHVa", zstd: "0123456789dfo:hHVvqckrltD:T:M:Czb:e:i:" }; // prettier-ignore
  const LONG = {
    gzip: { "stdout": "c", "to-stdout": "c", "decompress": "d", "uncompress": "d", "force": "f", "help": "h", "keep": "k", "list": "l", "license": "L", "no-name": "n", "name": "N", "quiet": "q", "silent": "q", "recursive": "r", "suffix": "S", "test": "t", "verbose": "v", "version": "V", "fast": "1", "best": "9", "synchronous": "", "rsyncable": "" }, // prettier-ignore
    bzip2: { "decompress": "d", "compress": "z", "keep": "k", "force": "f", "test": "t", "stdout": "c", "quiet": "q", "verbose": "v", "license": "L", "version": "V", "small": "s", "fast": "1", "best": "9", "help": "h" }, // prettier-ignore
    xz: { "compress": "z", "decompress": "d", "uncompress": "d", "test": "t", "list": "l", "keep": "k", "force": "f", "stdout": "c", "to-stdout": "c", "single-stream": "", "no-sparse": "", "suffix": "S", "files": "?", "format": "F", "check": "C", "extreme": "e", "fast": "0", "best": "9", "memlimit": "M", "threads": "T", "quiet": "q", "no-warn": "Q", "verbose": "v", "help": "h", "long-help": "H", "version": "V" }, // prettier-ignore
    zstd: { "decompress": "d", "uncompress": "d", "force": "f", "stdout": "c", "keep": "k", "rm": "", "test": "t", "list": "l", "quiet": "q", "verbose": "v", "ultra": "", "fast": "?", "help": "h", "version": "V", "threads": "T", "long": "?", "no-progress": "" }, // prettier-ignore
  };
  const EXT = { gzip: ".gz", bzip2: ".bz2", xz: ".xz", zstd: ".zst" };
  const HELP = {
    gzip: "Usage: gzip [OPTION]... [FILE]...\nCompress or uncompress FILEs (by default, compress FILES in-place).\n\nMandatory arguments to long options are mandatory for short options too.\n\n  -c, --stdout      write on standard output, keep original files unchanged\n  -d, --decompress  decompress\n  -f, --force       force overwrite of output file and compress links\n  -h, --help        give this help\n  -k, --keep        keep (don't delete) input files\n  -l, --list        list compressed file contents\n  -L, --license     display software license\n  -n, --no-name     do not save or restore the original name and timestamp\n  -N, --name        save or restore the original name and timestamp\n  -q, --quiet       suppress all warnings\n  -r, --recursive   operate recursively on directories\n      --rsyncable   make rsync-friendly archive\n  -S, --suffix=SUF  use suffix SUF on compressed files\n      --synchronous synchronous output (safer if system crashes, but slower)\n  -t, --test        test compressed file integrity\n  -v, --verbose     verbose mode\n  -V, --version     display version number\n  -1, --fast        compress faster\n  -9, --best        compress better\n\nWith no FILE, or when FILE is -, read standard input.\n\nReport bugs to <bug-gzip@gnu.org>.\n",
    bzip2:
      "bzip2, a block-sorting file compressor.  Version 1.0.8, 13-Jul-2019.\n\n   usage: bzip2 [flags and input files in any order]\n\n   -h --help           print this message\n   -d --decompress     force decompression\n   -z --compress       force compression\n   -k --keep           keep (don't delete) input files\n   -f --force          overwrite existing output files\n   -t --test           test compressed file integrity\n   -c --stdout         output to standard out\n   -q --quiet          suppress noncritical error messages\n   -v --verbose        be verbose (a 2nd -v gives more)\n   -L --license        display software version & license\n   -V --version        display software version & license\n   -s --small          use less memory (at most 2500k)\n   -1 .. -9            set block size to 100k .. 900k\n   --fast              alias for -1\n   --best              alias for -9\n\n   If invoked as `bzip2', default action is to compress.\n              as `bunzip2',  default action is to decompress.\n              as `bzcat', default action is to decompress to stdout.\n\n   If no file names are given, bzip2 compresses or decompresses\n   from standard input to standard output.  You can combine\n   short flags, so `-v -4' means the same as -v4 or -4v, &c.\n\n",
    xz: "Usage: xz [OPTION]... [FILE]...\nCompress or decompress FILEs in the .xz format.\n\n  -z, --compress      force compression\n  -d, --decompress    force decompression\n  -t, --test          test compressed file integrity\n  -l, --list          list information about .xz files\n  -k, --keep          keep (don't delete) input files\n  -f, --force         force overwrite of output file and (de)compress links\n  -c, --stdout        write to standard output and don't delete input files\n  -0 ... -9           compression preset; default is 6; take compressor *and*\n                      decompressor memory usage into account before using 7-9!\n  -e, --extreme       try to improve compression ratio by using more CPU time;\n                      does not affect decompressor memory requirements\n  -T, --threads=NUM   use at most NUM threads; the default is 1; set to 0\n                      to use as many threads as there are processor cores\n  -q, --quiet         suppress warnings; specify twice to suppress errors too\n  -v, --verbose       be verbose; specify twice for even more verbose\n  -h, --help          display this short help and exit\n  -H, --long-help     display the long help (lists also the advanced options)\n  -V, --version       display the version number and exit\n\nWith no FILE, or when FILE is -, read standard input.\n\nReport bugs to <lasse.collin@tukaani.org> (in English or Finnish).\nXZ Utils home page: <https://tukaani.org/xz/>\n",
    zstd: "*** zstd command line interface 64-bits v1.4.8, by Yann Collet ***\nUsage : \n      zstd [args] [FILE(s)] [-o file] \n\nFILE    : a filename \n          with no FILE, or when FILE is - , read standard input\nArguments : \n -#     : # compression level (1-19, default: 3) \n -d     : decompression \n -D DICT: use DICT as Dictionary for compression or decompression \n -o file: result stored into `file` (only 1 output file) \n -f     : overwrite output without prompting, also (de)compress links \n--rm    : remove source file(s) after successful de/compression \n -k     : preserve source file(s) (default) \n -h/-H  : display help/long help and exit \n",
  };
  const VERSION = {
    gzip: "gzip 1.10\nCopyright (C) 2018 Free Software Foundation, Inc.\nCopyright (C) 1993 Jean-loup Gailly.\nThis is free software.  You may redistribute copies of it under the terms of\nthe GNU General Public License <https://www.gnu.org/licenses/gpl.html>.\nThere is NO WARRANTY, to the extent permitted by law.\n\nWritten by Jean-loup Gailly.\n",
    bzip2: "bzip2, a block-sorting file compressor.  Version 1.0.8, 13-Jul-2019.\n",
    xz: "xz (XZ Utils) 5.2.5\nliblzma 5.2.5\n",
    zstd: "*** zstd command line interface 64-bits v1.4.8, by Yann Collet ***\n",
  };
  const percent = (from, to) => `${from ? ((1 - to / from) * 100).toFixed(1) : "0.0"}%`.padStart(6);

  /** tool: whose format; usual: what the name of the program already says ({ d, c }); said: the name in its messages */
  const squeezer = (tool, usual = {}, said = tool) =>
    function* (argv, ctx) {
      const { f, pos, bad } = IG.getopt(argv, SHORT[tool], LONG[tool]);
      const err = (text) => ctx.err(`${said}: ${text}\n`);
      if (bad) {
        if (tool === "bzip2") {
          const letter = bad.includes("--'") || !/^invalid/.test(bad) ? "--" : bad.slice(-2, -1);
          const flag = argv.find((a) => (letter === "--" ? /^--./ : /^-[^-]/).test(a) && a.includes(letter));
          ctx.err(`bzip2: Bad flag \`${flag}'\n${HELP.bzip2}`);
        } else if (tool === "zstd") ctx.err(`Incorrect parameters\n${HELP.zstd}`);
        else ctx.err(tool === "gzip" ? `gzip: ${bad}\nTry \`gzip --help' for more information.\n` : `${said}: ${bad}\n${said}: Try \`${said} --help' for more information.\n`); // prettier-ignore
        return result(1);
      }
      Object.assign(f, usual);
      if (f.h || f.H) return { stdout: HELP[tool], stderr: "", code: 0 };
      if (f.V || (f.L && tool !== "xz")) return { stdout: VERSION[tool], stderr: "", code: 0 };
      const { vfs: fs, user } = ctx;
      const undo = !f.z && (f.d || f.t || f.l);
      const ext = f.S ? (tool === "gzip" || f.S.startsWith(".") ? f.S : f.S) : EXT[tool];
      const level = Number([9, 8, 7, 6, 5, 4, 3, 2, 1].find((n) => f[n]) || (tool === "zstd" ? 3 : 6));
      const loud = f.v && !f.q;
      const totals = [0, 0, 0]; // compressed, whole, header of the last file
      const longest = Math.max(7, ...pos.map((x) => x.length));
      let count = 0;
      let code = 0;
      const worse = (n) => {
        if (n === 1 || !code) code = n;
      };
      const wrongFormat = (name) => {
        if (tool === "gzip") ctx.err(`\ngzip: ${name}: not in gzip format\n`);
        else if (tool === "bzip2") err(`${name} is not a bzip2 file.`);
        else if (tool === "xz") err(`${name}: File format not recognized`);
        else ctx.err(`zstd: ${name}: unsupported format \n`);
        worse(tool === "bzip2" ? 2 : 1);
      };
      /* ------ from the standard input */
      function stream() {
        if (undo ? typed(ctx) : shows(ctx) && !f.f) {
          if (tool === "gzip")
            ctx.err(`gzip: compressed data not ${undo ? "read from" : "written to"} a terminal. Use -f to force ${undo ? "de" : ""}compression.\nFor help, type: gzip -h\n`); // prettier-ignore
          else if (tool === "bzip2")
            ctx.err(`${said}: I won't ${undo ? "read compressed data from" : "write compressed data to"} a terminal.\n${said}: For help, type: \`${said} --help'.\n`); // prettier-ignore
          else if (tool === "xz")
            ctx.err(`${said}: Compressed data cannot be ${undo ? "read from" : "written to"} a terminal\n${said}: Try \`${said} --help' for more information.\n`); // prettier-ignore
          else ctx.err(undo ? "zstd: stdin is a console, aborting\n" : "zstd: stdout is a console, aborting\n");
          return worse(1);
        }
        const text = ctx.stdin;
        if (!undo) return ctx.out(MARK[tool] + text);
        const name =
          tool === "xz" ? "(stdin)" : tool === "bzip2" ? "(stdin)" : tool === "zstd" ? "/*stdin*\\" : "stdin";
        if (!text && tool === "gzip") return ctx.err("\ngzip: stdin: unexpected end of file\n") || worse(1);
        if (!text.startsWith(MARK[tool])) return f.f && f.c ? ctx.out(text) : wrongFormat(name);
        return f.t ? undefined : ctx.out(text.slice(MARK[tool].length));
      }
      function* one(name) {
        let path = own(fs, ctx.resolve(name));
        const missing = (shown) => {
          if (tool === "gzip") err(`${shown}: No such file or directory`);
          else if (tool === "bzip2") err(`Can't open input file ${shown}: No such file or directory.`);
          else if (tool === "xz") err(`${shown}: No such file or directory`);
          else ctx.err(`zstd: can't stat ${shown} : No such file or directory -- ignored \n`);
          worse(1);
        };
        if (!ctx.host.traversable(user, path)) return err(`${name}: Permission denied`) || worse(1);
        if (!fs.lexists(path)) {
          const longer = name.endsWith(ext) ? name : name + ext;
          if (!(undo && tool === "gzip" && fs.exists(ctx.resolve(longer)))) return missing(undo && tool === "gzip" ? longer : name); // prettier-ignore
          name = longer;
          path = own(fs, ctx.resolve(name));
        }
        const link = fs.lnode(path);
        const n = fs.node(path);
        if (!n) return missing(name);
        if (n.type === "d") {
          if (tool === "gzip" && f.r) {
            for (const c of fs.children(path)) yield* one(`${name.replace(/\/$/, "")}/${c.name}`);
            return undefined;
          }
          if (tool === "gzip") err(`${name} is a directory -- ignored`);
          else if (tool === "bzip2") err(`Input file ${name} is a directory.`);
          else if (tool === "xz") err(`${name}: Is a directory, skipping`);
          else ctx.err(`zstd: ${name} is a directory -- ignored \n`);
          return worse(tool === "bzip2" || tool === "zstd" ? 1 : 2);
        }
        const inPlace = !(f.c || f.t || f.l);
        if (inPlace && !f.f && link.type === "l" && tool !== "zstd") {
          if (tool === "gzip") err(`${name}: Too many levels of symbolic links`);
          else if (tool === "bzip2") err(`Input file ${name} is not a normal file.`);
          else err(`${name}: Is a symbolic link, skipping`);
          return worse(tool === "xz" ? 2 : 1);
        }
        if (inPlace && !f.f && !f.k && fs.names(n) > 1 && tool !== "zstd") {
          const more = fs.names(n) - 1;
          if (tool === "gzip") err(`${name} has ${more} other link${more > 1 ? "s" : ""}  -- unchanged`);
          else if (tool === "bzip2") err(`Input file ${name} has ${more} other link${more > 1 ? "s" : ""}.`);
          else err(`${name}: Input file has more than one hard link, skipping`);
          return worse(tool === "bzip2" ? 1 : 2);
        }
        const tail = undo && [ext, ".tgz", ".tbz2", ".tbz", ".txz", ".tzst"].find((x) => name.endsWith(x));
        let to = path + ext;
        let toName = name + ext;
        if (undo) {
          if (!tail && !f.c && !f.t && !f.l) {
            if (tool === "gzip") err(`${name}: unknown suffix -- ignored`);
            else if (tool === "xz")
              err(`${name}: ${n.content.startsWith(MARK.xz) ? "Filename has an unknown suffix, skipping" : "File format not recognized"}`); // prettier-ignore
            else if (tool === "zstd")
              ctx.err(`zstd: ${name}: unknown suffix (.zst/.tzst/.gz/.tgz/.lzma/.xz/.txz/.lz4/.tlz4 expected). Can't derive the output file name. Specify it with -o dstFileName. Ignoring.\n`); // prettier-ignore
            else err(`Can't guess original name for ${name} -- using ${name}.out`);
            if (tool !== "bzip2") return worse(tool === "gzip" || (tool === "xz" && n.content.startsWith(MARK.xz)) ? 2 : 1); // prettier-ignore
          }
          const plain = (x) => (tail ? x.slice(0, -tail.length) + (tail !== ext && tail.startsWith(".t") ? ".tar" : "") : `${x}.out`); // prettier-ignore
          [to, toName] = [plain(path), plain(name)];
        } else if (name.endsWith(ext) && inPlace) {
          if (tool === "gzip") err(`${name} already has ${ext} suffix -- unchanged`);
          else if (tool === "bzip2") err(`Input file ${name} already has ${ext} suffix.`);
          else if (tool === "xz") err(`${name}: File already has \`${ext}' suffix, skipping`);
          else ctx.err(`zstd: ${name}: already has ${ext} suffix -- ignored \n`);
          return worse(tool === "gzip" ? 0 : tool === "xz" ? 2 : 1);
        }
        if (tool === "zstd" && f.o && inPlace) [to, toName] = [ctx.resolve(f.o), f.o];
        if (!ctx.host.allowed(user, n, "r")) {
          if (tool === "bzip2") err(`Can't open input file ${name}: Permission denied.`);
          else if (tool === "zstd") ctx.err(`zstd: ${name}: Permission denied \n`);
          else err(`${name}: Permission denied`);
          return worse(1);
        }
        if (undo && tool === "bzip2" && inPlace && !f.f && fs.lexists(to)) return err(`Output file ${toName} already exists.`) || worse(1); // prettier-ignore
        const text = n.content;
        if (undo && !text.startsWith(MARK[tool])) return f.f && f.c ? ctx.out(text) : wrongFormat(name);
        const plain = undo ? text.slice(MARK[tool].length) : text;
        const whole = undo ? (n.origSize ?? bytesOf(plain).whole) : fs.fileSize(n);
        const packed = undo ? fs.fileSize(n) : squeezedSize(tool, plain, n.size, level, tool === "gzip" && !f.n ? VFS.base(name) : ""); // prettier-ignore
        const net = packed - 18 - (tool === "gzip" ? VFS.base(name).replace(/\.gz$/, "").length + 1 : 0);
        const rate = percent(whole, net);
        if (f.l) {
          totals[0] += packed;
          totals[1] += whole;
          totals[2] = packed - net;
          if (tool === "gzip")
            ctx.out(`${f.v ? `defla ${crc(plain)} ${IG.strftime("%b %e %R", n.mtime, IG.zoneFor(ctx, n.mtime))} ` : ""}${String(packed).padStart(19)} ${String(whole).padStart(19)} ${rate} ${toName}\n`); // prettier-ignore
          else if (tool === "xz")
            ctx.out(`    1       1 ${human(packed)} ${human(whole)}  ${(packed / (whole || 1)).toFixed(3)}  CRC64   ${name}\n`); // prettier-ignore
          else
            ctx.out(
              `     1      0  ${human(packed)}  ${human(whole)}  ${(whole / packed).toFixed(3)}  XXH64  ${name}\n`,
            );
          return undefined;
        }
        if (f.t) {
          if (loud && tool === "gzip") ctx.err(`${name}:\t OK\n`);
          if (loud && tool === "bzip2") ctx.err(`  ${name}:   ok\n`);
          return undefined;
        }
        if (f.c) {
          if (loud && tool === "gzip") ctx.err(`${name}:\t${rate}\n`);
          return ctx.out(undo ? plain : MARK[tool] + plain);
        }
        if (fs.lexists(to) && !f.f) {
          if (tool === "gzip" || tool === "zstd") {
            const question = tool === "gzip" ? `gzip: ${toName} already exists; do you wish to overwrite (y or n)? ` : `zstd: ${toName} already exists; overwrite (y/n) ? `; // prettier-ignore
            const yes = typed(ctx) && (yield* IG.saysYes(ctx, question));
            if (!yes) {
              if (tool === "zstd")
                ctx.err(typed(ctx) ? "Not overwritten  \n" : `zstd: ${toName} already exists; not overwritten  \n`); // prettier-ignore
              else ctx.err(typed(ctx) ? "\tnot overwritten\n" : `gzip: ${toName} already exists;\tnot overwritten\n`);
              return worse(tool === "zstd" ? 1 : 2);
            }
          } else {
            err(tool === "xz" ? `${toName}: File exists` : `Output file ${toName} already exists.`);
            return worse(1);
          }
        }
        if (!ctx.shell.canDelete(to)) {
          if (tool === "bzip2") err(`Can't create output file ${toName}: Permission denied.`);
          else if (tool === "zstd") ctx.err(`zstd: ${toName}: Permission denied \n`);
          else err(`${toName}: Permission denied`);
          return worse(1);
        }
        if (fs.lexists(to)) fs.remove(to, true);
        const all = user === "root";
        const made = fs.write(to, undo ? plain : MARK[tool] + plain, {
          owner: all ? n.owner : user,
          group: all ? n.group : ctx.group,
          mode: n.mode,
          mtime: n.mtime,
          size: undo ? n.origSize : packed,
        });
        if (!undo) made.origSize = n.size;
        const keeps = f.k || (tool === "zstd" && !f.rm);
        if (!keeps) fs.remove(path, true);
        if (tool === "gzip" && loud) ctx.err(`${name}:\t${rate} -- ${keeps ? "created" : "replaced with"} ${toName}\n`);
        if (tool === "bzip2" && loud && !undo) ctx.err(`  ${name}: ${" ".repeat(Math.max(0, longest - name.length))}${(whole / packed).toFixed(3).padStart(6)}:1, ${((packed * 8) / whole).toFixed(3).padStart(6)} bits/byte, ${((1 - packed / whole) * 100).toFixed(2).padStart(5)}% saved, ${whole} in, ${packed} out.\n`); // prettier-ignore
        if (tool === "bzip2" && loud && undo) ctx.err(`  ${name}: done\n`);
        if (tool === "xz" && loud) ctx.err(`${name} (${count}/${pos.length})\n${`  100 %${`${human(packed)} / ${human(whole)}`.padStart(28)} = ${(packed / (whole || 1)).toFixed(3)}`}\n`); // prettier-ignore
        if (tool === "zstd" && !f.q) ctx.err(undo ? `${name.padEnd(20)}: ${whole} bytes \n` : `${name.padEnd(20)} :${((packed / (whole || 1)) * 100).toFixed(2).padStart(6)}%   (${String(whole).padStart(6)} => ${String(packed).padStart(6)} bytes, ${toName}) \n`); // prettier-ignore
        return undefined;
      }
      if (f.l && !f.q) {
        if (tool === "gzip") ctx.out(`${f.v ? "method  crc     date  time  " : ""}         compressed        uncompressed  ratio uncompressed_name\n`); // prettier-ignore
        if (tool === "xz") ctx.out("Strms  Blocks   Compressed Uncompressed  Ratio  Check   Filename\n");
        if (tool === "zstd") ctx.out("Frames  Skips  Compressed  Uncompressed  Ratio  Check  Filename\n");
      }
      for (const name of pos.length ? pos : ["-"]) {
        count++;
        if (name === "-") stream();
        else yield* one(name);
      }
      if (f.l && tool === "gzip" && pos.length > 1 && !f.q)
        ctx.out(`${" ".repeat(f.v ? 28 : 0)}${String(totals[0]).padStart(19)} ${String(totals[1]).padStart(19)} ${percent(totals[1], totals[0] - totals[2])} (totals)\n`); // prettier-ignore
      ctx.world.reconcile();
      return result(code);
    };
  const crc = (text) => IG.crc32(bytesOf(text).bytes).toString(16).padStart(8, "0");
  const human = (n) => {
    const unit = ["B", "KiB", "MiB", "GiB"];
    let i = 0;
    while (n >= 10000 && i < 3) {
      n /= 1024;
      i++;
    }
    return `${i ? n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : n.toLocaleString("en-US")} ${unit[i]}`.padStart(12); // prettier-ignore
  };
  C.gzip = squeezer("gzip");
  C.gunzip = squeezer("gzip", { d: 1 });
  C.zcat = squeezer("gzip", { d: 1, c: 1 });
  C.bzip2 = squeezer("bzip2");
  C.bunzip2 = squeezer("bzip2", { d: 1 }, "bunzip2");
  C.bzcat = squeezer("bzip2", { d: 1, c: 1 }, "bzcat");
  C.xz = squeezer("xz");
  C.unxz = squeezer("xz", { d: 1 }, "unxz");
  C.xzcat = squeezer("xz", { d: 1, c: 1 }, "xzcat");
  C.zstd = squeezer("zstd");
  C.unzstd = squeezer("zstd", { d: 1 });
  C.zstdcat = squeezer("zstd", { d: 1, c: 1 });

  /* ================================================================ zip */
  /* An entry: {path, type, content, size, packed (what it takes), mode, owner, group, mtime, target, key (it is encrypted)} */
  const zipSize = (entries) => entries.reduce((n, e) => n + 30 + 28 + 46 + 24 + 2 * e.path.length + (e.packed ?? held(e)) + (e.key ? 16 : 0), 22) + (entries.length ? 0 : 0); // prettier-ignore
  const save = (ctx, path, entries) => {
    const old = ctx.vfs.node(path);
    ctx.vfs.write(path, ZIP + JSON.stringify(entries), {
      ...(old ? {} : { owner: ctx.user, group: ctx.group, mode: 0o666 & ~ctx.shell.mask() }),
      size: zipSize(entries),
    });
  };
  const load = (content) => (content.startsWith(ZIP) ? JSON.parse(content.slice(ZIP.length)) : null);
  const saved = (e) => {
    const [n, m] = [held(e), e.packed ?? held(e)];
    return n > m ? Math.floor((1 + Math.floor((200 * (n - m)) / n)) / 2) : 0;
  };
  /** A pattern of zip: * and ? also stand for a slash. */
  const like = (pattern) => {
    let re = "";
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i];
      const end = ch === "[" ? pattern.indexOf("]", i + 1) : -1;
      if (ch === "*") re += "[^]*";
      else if (ch === "?") re += "[^]";
      else if (end > 0) {
        re += `[${pattern
          .slice(i + 1, end)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\")}]`;
        i = end;
      } else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp(`^${re}$`);
  };
  const ZIP_HELP =
    "Copyright (c) 1990-2008 Info-ZIP - Type 'zip \"-L\"' for software license.\nZip 3.0 (July 5th 2008). Usage:\nzip [-options] [-b path] [-t mmddyyyy] [-n suffixes] [zipfile list] [-xi list]\n  The default action is to add or replace zipfile entries from list, which\n  can include the special name - to compress standard input.\n  If zipfile and list are omitted, zip compresses stdin to stdout.\n  -f   freshen: only changed files  -u   update: only changed or new files\n  -d   delete entries in zipfile    -m   move into zipfile (delete OS files)\n  -r   recurse into directories     -j   junk (don't record) directory names\n  -0   store only                   -l   convert LF to CR LF (-ll CR LF to LF)\n  -1   compress faster              -9   compress better\n  -q   quiet operation              -v   verbose operation/print version info\n  -c   add one-line comments        -z   add zipfile comment\n  -@   read names from stdin        -o   make zipfile as old as latest entry\n  -x   exclude the following names  -i   include only the following names\n  -F   fix zipfile (-FF try harder) -D   do not add directory entries\n  -A   adjust self-extracting exe   -J   junk zipfile prefix (unzipsfx)\n  -T   test zipfile integrity       -X   eXclude eXtra file attributes\n  -y   store symbolic links as the link instead of the referenced file\n  -e   encrypt                      -n   don't compress these suffixes\n  -h2  show more help\n  \n";
  const ZIP_LONG = { "recurse-paths": "r", "update": "u", "freshen": "f", "delete": "d", "move": "m", "junk-paths": "j", "quiet": "q", "verbose": "v", "encrypt": "e", "password": "P", "exclude": "x", "include": "i", "test": "T", "symlinks": "y", "no-dir-entries": "D", "names-stdin": "@", "help": "h", "license": "L", "version": "v" }; // prettier-ignore
  C.zip = function* (argv, ctx) {
    const f = { x: [], i: [] };
    const pos = [];
    const wrong = (text, code = 16) => ctx.err(`\nzip error: Invalid command arguments (${text})\n`) || result(code);
    if (!argv.length) return { stdout: ZIP_HELP, stderr: "", code: 0 };
    let list = null; // -x and -i take all the names that follow
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === "@" && list) {
        list = null;
        continue;
      }
      if (a.startsWith("--") && a.length > 2) {
        const [, word, value] = /^--([^=]*)(?:=([^]*))?$/.exec(a);
        const name =
          Object.keys(ZIP_LONG).find((x) => x === word) || Object.keys(ZIP_LONG).find((x) => x.startsWith(word));
        if (!name) return wrong(`long option '${word}' not supported`);
        const key = ZIP_LONG[name];
        list = key === "x" || key === "i" ? f[key] : null;
        if (list) list.push(...(value ? [value] : []));
        else f[key] = key === "P" ? (value ?? argv[++i]) : true;
        continue;
      }
      if (/^-./.test(a)) {
        list = null;
        for (let j = 1; j < a.length; j++) {
          const ch = a[j];
          if (ch === "x" || ch === "i") {
            list = f[ch];
            if (a.slice(j + 1)) list.push(a.slice(j + 1).replace(/^=/, ""));
            break;
          }
          if ("PbtnZ".includes(ch)) {
            f[ch] = a.slice(j + 1) || argv[++i];
            if (f[ch] === undefined) return wrong(`option '${ch}' (${{ P: "password", b: "temp-path", t: "from-date", n: "suffixes", Z: "compression-method" }[ch]}) requires a value`); // prettier-ignore
            if (ch === "Z" && !/^(s|d|b)/.test(f.Z)) {
              ctx.err(`\tzip warning: valid compression methods are:  store, deflate, bzip2\n\tzip warning: unknown compression method found:  ${f.Z}\n`); // prettier-ignore
              return wrong("Option -Z (--compression-method):  unknown method");
            }
            break;
          }
          if (!"rufdmjqveTyD@0123456789lcozAJFXhLgSkp$".includes(ch))
            return wrong(`short option '${ch}' not supported`);
          f[ch] = (f[ch] || 0) + 1;
        }
        continue;
      }
      (list || pos).push(a);
    }
    if (f.h) return { stdout: ZIP_HELP, stderr: "", code: 0 };
    if (f.v && !pos.length) return { stdout: "Copyright (c) 1990-2008 Info-ZIP - Type 'zip \"-L\"' for software license.\nThis is Zip 3.0 (July 5th 2008), by Info-ZIP.\n", stderr: "", code: 0 }; // prettier-ignore
    const { vfs: fs, user, host: h } = ctx;
    const [given, ...names] = pos;
    if (given === undefined) return { stdout: ZIP_HELP, stderr: "", code: 0 };
    const shown = given === "-" || /\.[^/]*$/.test(VFS.base(given)) ? given : `${given}.zip`;
    const file = ctx.resolve(shown);
    const before = fs.exists(file) && !fs.isDir(file) ? load(fs.read(file)) : [];
    if (!before) return ctx.err(`\nzip error: Zip file structure invalid (${shown})\n`) || result(3);
    const entries = before.slice();
    const nothing = () => ctx.err(`\nzip error: Nothing to do! (${shown})\n`) || result(12);
    const noFile = (why) => ctx.err(`zip I/O error: ${why}\nzip error: Could not create output file (${shown})\n`) || result(15); // prettier-ignore
    const say = (text) => f.q || ctx.out(text);
    if (f.T && !names.length) return before.length ? say(`test of ${shown} OK\n`) || result() : nothing();
    if (f["@"]) names.push(...ctx.stdin.split("\n").filter(Boolean));
    if (!names.length && !f.u && !f.f) return nothing();
    const why = IG.cannotWrite(ctx, file) || (ctx.shell.canDelete(file) ? null : "Permission denied");
    if (f.d) {
      const pats = names.map(like);
      const gone = entries.filter((e) => pats.some((re) => re.test(e.path)));
      names.forEach((n, i) => entries.some((e) => pats[i].test(e.path)) || ctx.err(`\tzip warning: name not matched: ${n}\n`)); // prettier-ignore
      if (!gone.length) return nothing();
      if (why) return noFile(why);
      for (const e of gone) say(`deleting: ${e.path}\n`);
      const left = entries.filter((e) => !gone.includes(e));
      if (left.length) save(ctx, file, left);
      else {
        ctx.err("\tzip warning: zip file empty\n");
        fs.remove(file, true);
      }
      return result();
    }
    /* ------ what goes in */
    const found = []; // {path (in the archive), at, node}
    const outs = f.x.map(like);
    const ins = f.i.map(like);
    const add = (at, name) => {
      const n = f.y ? fs.lnode(at) : fs.node(at);
      if (!n || at === file) return;
      const path = f.j ? VFS.base(name) : name.replace(/^\/+/, "").replace(/^(\.\/)+/, "").replace(/\/+$/, ""); // prettier-ignore
      const dir = n.type === "d";
      const entry = dir ? `${path}/` : path;
      const wanted = !outs.some((re) => re.test(entry)) && (!ins.length || ins.some((re) => re.test(entry)));
      if (wanted && path && path !== "." && !(dir && (f.j || f.D)) && !found.some((x) => x.path === entry))
        found.push({ path: entry, at, node: n });
      if (dir && f.r) for (const c of fs.children(at)) add(c.path, `${name.replace(/\/$/, "")}/${c.name}`);
    };
    if ((f.u || f.f) && !names.length) names.push(...entries.map((e) => e.path));
    for (const name of names) {
      const at = ctx.resolve(name);
      if (name === "-")
        found.push({ path: "-", at: "", node: { type: "f", content: ctx.stdin, mode: 0o10600, owner: user, group: ctx.group, mtime: ctx.world.now() } }); // prettier-ignore
      else if (h.traversable(user, at) && (f.y ? fs.lexists(at) : fs.exists(at))) add(at, name);
      else if (!f.f) ctx.err(`\tzip warning: name not matched: ${name}\n`);
    }
    if (!found.length) return nothing();
    if (why) return noFile(why);
    let key = f.P;
    if (f.e) {
      key = yield* ctx.ask("Enter password: ", { hidden: true, tty: true, to: 2 });
      if (key === undefined) return wrong("stdin is not a terminal");
      const again = yield* ctx.ask("Verify password: ", { hidden: true, tty: true, to: 2 });
      if (key !== again) return wrong("password verification failed");
      if (!key) return wrong("zero length password not allowed");
    }
    let [skipped, lost, read] = [0, 0, 0];
    let changed = false;
    for (const x of found) {
      const n = x.node;
      const at = entries.findIndex((e) => e.path === x.path);
      if ((f.f || f.u) && at >= 0 && n.mtime <= entries[at].mtime) continue;
      if (f.f && at < 0) continue;
      const head = at < 0 ? "  adding: " : "updating: ";
      if (n.type === "f" && x.at && !h.allowed(user, n, "r")) {
        say(`${head}${x.path}\n`);
        ctx.err(`zip warning: Permission denied\n\tzip warning: could not open for reading: ${x.path}\n`);
        skipped++;
        lost += fs.fileSize(n);
        continue;
      }
      const e = { path: x.path, type: n.type, content: n.type === "f" ? n.content : undefined, size: n.type === "f" ? n.size : undefined, target: n.target, mode: n.mode, owner: n.owner, group: n.group, mtime: n.mtime }; // prettier-ignore
      const whole = held(e);
      const level = [9, 8, 7, 6, 5, 4, 3, 2, 1].find((k) => f[k]) || 6;
      const small = e.type === "f" && whole && !f["0"] && !/\.(Z|zip|zoo|arc|lzh|arj)$/i.test(e.path) ? squeezedSize("gzip", n.content, n.size, level) - 18 : whole; // prettier-ignore
      e.packed = Math.min(small, whole);
      if (key && e.type === "f") e.key = key;
      if (at < 0) entries.push(e);
      else entries[at] = e;
      read++;
      changed = true;
      say(`${head}${e.path} (${e.packed < whole ? "deflated" : "stored"} ${saved(e)}%)\n`);
    }
    if (skipped) ctx.err(`\nzip warning: Not all files were readable\n  files/entries read:  ${read} (${found.reduce((s, x) => s + (h.allowed(user, x.node, "r") && x.node.type === "f" ? fs.fileSize(x.node) : 0), 0)} bytes)  skipped:  ${skipped} (${lost} bytes)\n`); // prettier-ignore
    if (!changed && !skipped) return result(12);
    if (!entries.length) return ctx.err("\tzip warning: zip file empty\n") || result(18);
    if (given === "-") ctx.out(ZIP + JSON.stringify(entries));
    else save(ctx, file, entries);
    if (f.T) say(`test of ${shown} OK\n`);
    if (f.m) for (const x of found.slice().reverse()) if (x.at && fs.lexists(x.at) && !(x.node.type === "d" && fs.children(x.at).length) && ctx.shell.canDelete(x.at)) fs.remove(x.at, true); // prettier-ignore
    ctx.world.reconcile();
    return result(skipped ? 18 : 0);
  };

  /* ================================================================ unzip */
  const UNZIP_HELP = (debian) => `UnZip 6.00 of 20 April 2009, by ${debian ? "Debian. Original by Info-ZIP.\n" : "Info-ZIP.  Maintained by C. Spieler.  Send\nbug reports using http://www.info-zip.org/zip-bug.html; see README for details.\n"}\nUsage: unzip [-Z] [-opts[modifiers]] file[.zip] [list] [-x xlist] [-d exdir]\n  Default action is to extract files in list, except those in xlist, to exdir;\n  file[.zip] may be a wildcard.  -Z => ZipInfo mode ("unzip -Z" for usage).\n\n  -p  extract files to pipe, no messages     -l  list files (short format)\n  -f  freshen existing files, create none    -t  test compressed archive data\n  -u  update files, create if necessary      -z  display archive comment only\n  -v  list verbosely/show version info       -T  timestamp archive to latest\n  -x  exclude files that follow (in xlist)   -d  extract files into exdir\nmodifiers:\n  -n  never overwrite existing files         -q  quiet mode (-qq => quieter)\n  -o  overwrite files WITHOUT prompting      -a  auto-convert any text files\n  -j  junk paths (do not make directories)   -aa treat ALL files as text\n  -U  use escapes for all non-ASCII Unicode  -UU ignore any Unicode fields\n  -C  match filenames case-insensitively     -L  make (some) names lowercase\n  -X  restore UID/GID info                   -V  retain VMS version numbers\n  -K  keep setuid/setgid/tacky permissions   -M  pipe through "more" pager\n${debian ? "  -O CHARSET  specify a character encoding for DOS, Windows and OS/2 archives\n  -I CHARSET  specify a character encoding for UNIX and other archives\n\n" : ""}See "unzip -hh" or unzip.txt for more help.  Examples:\n  unzip data1 -x joe   => extract all files except joe from zipfile data1.zip\n  unzip -p foo | more  => send contents of foo.zip via pipe into program more\n  unzip -fo foo ReadMe => quietly replace existing ReadMe if archive file newer\n`; // prettier-ignore
  C.unzip = function* (argv, ctx) {
    const f = {};
    const pos = [];
    const not = [];
    const debian = ctx.host.os !== "rhel";
    const help = (code) => (code ? ctx.err(UNZIP_HELP(debian)) : ctx.out(UNZIP_HELP(debian))) || result(code);
    if (argv.includes("--help") || argv.includes("-h")) return help(0);
    let skip = false; // after -x
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (!/^-./.test(a)) {
        (skip ? not : pos).push(a);
        continue;
      }
      for (let j = 1; j < a.length; j++) {
        const ch = a[j];
        if (ch === "d" || ch === "P" || ch === "O" || ch === "I") {
          f[ch] = a.slice(j + 1) || argv[++i];
          if (f[ch] === undefined) return help(10);
          skip = false;
          break;
        }
        if (ch === "x") skip = true;
        else if ("pflutzvTnoqajUCLXVKMZ12sh:W".includes(ch)) f[ch] = (f[ch] || 0) + 1;
        else return help(10);
      }
    }
    if (f.v && !pos.length) return { stdout: UNZIP_HELP(debian).split("\n").slice(0, debian ? 1 : 2).join("\n") + "\n", stderr: "", code: 0 }; // prettier-ignore
    if (!pos.length) return help(0);
    const { vfs: fs, host: h, user } = ctx;
    const [name, ...list] = pos;
    const found = [name, `${name}.zip`, `${name}.ZIP`].find((x) => fs.exists(ctx.resolve(x)) && h.traversable(user, ctx.resolve(x)) && !fs.isDir(ctx.resolve(x))); // prettier-ignore
    if (!found) return ctx.err(`unzip:  cannot find or open ${name}, ${name}.zip or ${name}.ZIP.\n`) || result(9);
    if (!ctx.shell.canRead(ctx.resolve(found))) return ctx.err(`error:  cannot open zipfile [ ${found} ]\n        Permission denied\nunzip:  cannot find or open ${name}, ${name}.zip or ${name}.ZIP.\n`) || result(9); // prettier-ignore
    const entries = load(fs.read(ctx.resolve(found)));
    const pipe = f.p || f.Z;
    if (!pipe && !f.q) ctx.out(`Archive:  ${found}\n`);
    if (!entries) {
      ctx.err(`  End-of-central-directory signature not found.  Either this file is not\n  a zipfile, or it constitutes one disk of a multi-part archive.  In the\n  latter case the central directory and zipfile comment will be found on\n  the last disk(s) of this archive.\nunzip:  cannot find zipfile directory in one of ${found} or\n        ${found}.zip, and cannot find ${found}.ZIP, period.\n`); // prettier-ignore
      return result(9);
    }
    const wanted = list.map(like);
    const outs = not.map(like);
    const some = entries.filter((e) => (!list.length || wanted.some((re) => re.test(e.path))) && !outs.some((re) => re.test(e.path))); // prettier-ignore
    const when = (e) => IG.strftime(debian ? "%Y-%m-%d %R" : "%m-%d-%Y %R", e.mtime, IG.zoneFor(ctx, e.mtime));
    const files = (n) => `${n} file${n === 1 ? "" : "s"}`;
    const total = (es, of) => es.reduce((n, e) => n + of(e), 0);
    const takes = (e) => (e.packed ?? held(e)) + (e.key ? 12 : 0);
    const cut = (from, to) => (from > to ? Math.floor((1 + Math.floor((200 * (from - to)) / from)) / 2) : 0);
    const no = (e) => e.type === "f" && takes(e) < held(e);
    if (f.Z) {
      if (f["1"]) return ctx.out(some.map((e) => `${e.path}\n`).join("")) || result(some.length ? 0 : 11);
      ctx.out(
        `Archive:  ${found}\nZip file size: ${fs.fileSize(fs.node(ctx.resolve(found)))} bytes, number of entries: ${entries.length}\n`,
      );
      for (const e of some) ctx.out(`${IG.modeStr(e)}  3.0 unx ${String(held(e)).padStart(8)} ${e.type === "f" ? (e.key ? "T" : "t") : "b"}x ${no(e) ? "defN" : "stor"} ${IG.strftime("%y-%b-%d %R", e.mtime, IG.zoneFor(ctx, e.mtime))} ${e.path}\n`); // prettier-ignore
      const [a, b] = [total(some, held), total(some, takes)];
      ctx.out(`${files(some.length)}, ${a} bytes uncompressed, ${b} bytes compressed:  ${(a ? ((a - b) / a) * 100 : 0).toFixed(1)}%\n`); // prettier-ignore
      return result(some.length || !list.length ? 0 : 11);
    }
    if (f.l || f.v) {
      const [a, b] = [total(some, held), total(some, takes)];
      if (f.v) {
        ctx.out(" Length   Method    Size  Cmpr    Date    Time   CRC-32   Name\n--------  ------  ------- ---- ---------- ----- --------  ----\n"); // prettier-ignore
        for (const e of some) ctx.out(`${String(held(e)).padStart(8)}  ${no(e) ? "Defl:N" : "Stored"} ${String(takes(e)).padStart(8)} ${String(cut(held(e), takes(e))).padStart(3)}% ${when(e)} ${crc(e.type === "f" ? e.content || "" : e.target || "")}  ${e.path}\n`); // prettier-ignore
        ctx.out(`--------          -------  ---                            -------\n${String(a).padStart(8)}         ${String(b).padStart(8)} ${String(cut(a, b)).padStart(3)}%                            ${files(some.length)}\n`); // prettier-ignore
      } else {
        ctx.out("  Length      Date    Time    Name\n---------  ---------- -----   ----\n");
        for (const e of some) ctx.out(`${String(held(e)).padStart(9)}  ${when(e)}   ${e.path}\n`);
        ctx.out(`---------                     -------\n${String(a).padStart(9)}                     ${files(some.length)}\n`); // prettier-ignore
      }
      return result(some.length || !list.length ? 0 : 11);
    }
    let code = 0;
    /* A file with a password: it is asked for three times, and remembered for the next one */
    let key = f.P;
    function* opens(e, shown) {
      if (!e.key || e.key === key) return true;
      let question = `[${found}] ${e.path} password: `;
      for (let i = 0; i < 3 && f.P === undefined; i++) {
        key = yield* ctx.ask(question, { hidden: true, tty: true, to: 2 });
        if (key === undefined || key === null || key === "") break;
        if (key === e.key) return true;
        question = "password incorrect--reenter: ";
      }
      if (key === undefined || (key === "" && f.P === undefined))
        ctx.err(`   skipping: ${shown.padEnd(22)}  unable to get password\n`); // prettier-ignore
      else ctx.err(`   skipping: ${shown.padEnd(22)}  incorrect password\n`);
      code = 82;
      return false;
    }
    if (f.t) {
      let bad = 0;
      for (const e of some) {
        if (!(yield* opens(e, e.path))) bad++;
        else if (!f.q) ctx.out(`    testing: ${e.path.padEnd(22)}   OK\n`);
      }
      if (!bad) ctx.out(`${some.length === entries.length ? "No errors detected in compressed data of" : some.length === 1 ? "No errors detected in" : "No errors detected in"} ${found}${some.length === entries.length ? "" : ` for the ${some.length} file${some.length === 1 ? "" : "s"} tested`}.\n`); // prettier-ignore
      return result(code);
    }
    const missed = () => {
      for (const [i, re] of wanted.entries()) {
        if (entries.some((e) => re.test(e.path))) continue;
        ctx.err(`caution: filename not matched:  ${list[i]}\n`);
        code = 11;
      }
    };
    if (f.p || f.c) {
      for (const e of some) {
        if (e.type === "d" || !(yield* opens(e, e.path))) continue;
        if (f.c) ctx.out(`${no(e) ? "  inflating" : " extracting"}: ${e.path.padEnd(22)}  \n`);
        ctx.out((e.type === "l" ? e.target : e.content || "") + (f.c ? "\n" : ""));
      }
      missed();
      return result(code);
    }
    /* ------ out of the archive */
    const dest = f.d === undefined ? ctx.cwd : ctx.resolve(f.d);
    if (!fs.isDir(dest)) {
      const parent = VFS.parent(dest);
      const cannot = !fs.isDir(parent) ? "No such file or directory" : fs.lexists(dest) ? "File exists" : ctx.shell.canWrite(dest) ? "" : "Permission denied"; // prettier-ignore
      if (cannot)
        return ctx.err(`checkdir:  cannot create extraction directory: ${f.d}\n           ${cannot}\n`) || result(2);
      if (!f.f) fs.mkdirp(dest, { owner: user, group: ctx.group, mode: 0o777 & ~ctx.shell.mask() });
    }
    const shownIn = (p) => (f.d === undefined ? p : `${f.d.replace(/\/$/, "")}/${p}`);
    const say = (text) => f.q || ctx.out(text);
    const links = [];
    let all = f.o ? "A" : f.n ? "N" : "";
    let ended = false; // nobody answers any more
    for (const e of some) {
      const inside = (f.j ? VFS.base(e.path) : e.path).replace(/^\/+/, "");
      let at = VFS.norm(inside, dest);
      let shown = shownIn(inside);
      if (!`${at}/`.startsWith(dest === "/" ? "/" : `${dest}/`))
        at = VFS.norm(inside.replace(/(^|\/)\.\.(?=\/)/g, ""), dest);
      const dir = e.type === "d";
      if (dir) {
        if (f.j || f.f || fs.isDir(at)) continue;
        if (!ctx.shell.canWrite(at)) {
          ctx.err(`checkdir error:  cannot create ${shown.replace(/\/$/, "")}\n                 Permission denied\n                 unable to process ${e.path}.\n`); // prettier-ignore
          code = Math.max(code, 2);
          continue;
        }
        fs.mkdirp(at, { owner: user, group: ctx.group, mode: e.mode & ~ctx.shell.mask(), mtime: e.mtime });
        say(`   creating: ${shown}\n`);
        continue;
      }
      let there = fs.lnode(at);
      if (!there && f.f) continue;
      if (there && (f.u || f.f) && there.mtime >= e.mtime) continue;
      let again = false;
      while (there && !again) {
        const answer = all || (yield* ctx.ask(`replace ${shown}? [y]es, [n]o, [A]ll, [N]one, [r]ename: `, { to: 2 }));
        if (typeof answer !== "string") {
          ctx.err(' NULL\n(EOF or read error, treating as "[N]one" ...)\n');
          [all, code, ended] = ["N", Math.max(code, 1), true];
        } else if (/^A/.test(answer)) [all, again] = ["A", true];
        else if (/^[yY]/.test(answer)) again = true;
        else if (/^N/.test(answer)) all = "N";
        else if (/^r/.test(answer)) {
          const other = yield* ctx.ask("new name: ", { to: 2 });
          if (!other) continue;
          [at, shown] = [VFS.norm(other, ctx.cwd), other];
          there = fs.lnode(at);
          continue;
        } else if (!/^n/.test(answer)) {
          ctx.err(`error:  invalid response [${answer ? answer[0] : "{ENTER}"}]\n`);
          continue;
        }
        if (!again) break;
      }
      if (ended && there) break;
      if (there && !again) continue;
      if (!(yield* opens(e, shown))) continue;
      const parent = VFS.parent(at);
      if (!fs.isDir(parent) && ctx.shell.canWrite(parent)) fs.mkdirp(parent, { owner: user, group: ctx.group });
      const why = !fs.isDir(parent) ? "No such file or directory" : ctx.shell.canDelete(at) ? "" : "Permission denied";
      if (why) {
        ctx.err(`error:  cannot ${there ? "delete old" : "create"} ${shown}\n        ${why}\n`);
        code = 50;
        continue;
      }
      if (there) fs.remove(at, true);
      if (e.type === "l") {
        fs.symlink(e.target, at, { owner: user, group: ctx.group });
        links.push([shown, e.target]);
        say(`    linking: ${shown.padEnd(22)}  -> ${e.target} \n`);
        continue;
      }
      fs.write(at, e.content || "", {
        owner: user,
        group: ctx.group,
        mode: e.mode & 0o777,
        size: e.size,
        mtime: e.mtime,
      });
      say(`${no(e) ? "  inflating" : " extracting"}: ${shown.padEnd(22)}  \n`);
    }
    if (links.length) say(`finishing deferred symbolic links:\n${links.map(([a, b]) => `  ${a.padEnd(22)} -> ${b}\n`).join("")}`); // prettier-ignore
    missed();
    ctx.world.reconcile();
    return result(code);
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
