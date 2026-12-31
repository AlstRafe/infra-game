/* Passwords as /etc/shadow keeps them: SHA-512 and crypt(3) with the methods $6$, $5$, $1$ and $apr1$, letter for letter
 * as glibc and `openssl passwd`. Ubuntu's own method (yescrypt, $y$) is only imitated: it looks the same and tells a right
 * password from a wrong one, but the letters are not the ones of a real machine. */
(function (IG) {
  "use strict";
  const bytesOf = (s) => (s instanceof Uint8Array ? s : new TextEncoder().encode(String(s)));

  /* ---------------------------------------------------------------- SHA-512 and SHA-384 */
  // the round constants are worked out (cube and square roots of the primes) rather than written down
  const [KH, KL, H512, H384] = (() => {
    const root = (n, k) => {
      let x = 1n << BigInt(Math.ceil(n.toString(2).length / k));
      for (;;) {
        const y = ((BigInt(k) - 1n) * x + n / x ** BigInt(k - 1)) / BigInt(k);
        if (y >= x) return x & ((1n << 64n) - 1n);
        x = y;
      }
    };
    const primes = [];
    for (let n = 2; primes.length < 80; n++) if (primes.every((p) => n % p)) primes.push(n);
    const K = primes.map((p) => root(BigInt(p) << 192n, 3));
    const high = (x) => Number(x >> 32n) | 0;
    const low = (x) => Number(x & 0xffffffffn) | 0;
    const start = (ps) => ps.map((p) => root(BigInt(p) << 128n, 2)).flatMap((x) => [high(x), low(x)]);
    return [Int32Array.from(K, high), Int32Array.from(K, low), start(primes.slice(0, 8)), start(primes.slice(8, 16))];
  })();
  const WH = new Int32Array(80);
  const WL = new Int32Array(80);
  const over = (n) => (n / 4294967296) | 0; // what goes over into the upper half
  /** The digest as bytes. first: the start values, size: how many bytes of it. */
  function sha2(text, first, size) {
    const src = bytesOf(text);
    const m = new Uint8Array(((src.length + 17 + 127) >> 7) << 7);
    m.set(src);
    m[src.length] = 0x80;
    const view = new DataView(m.buffer);
    view.setUint32(m.length - 8, Math.floor(src.length / 2 ** 29));
    view.setUint32(m.length - 4, (src.length * 8) >>> 0);
    const H = Int32Array.from(first);
    for (let at = 0; at < m.length; at += 128) {
      for (let i = 0; i < 16; i++) {
        WH[i] = view.getInt32(at + i * 8);
        WL[i] = view.getInt32(at + i * 8 + 4);
      }
      for (let i = 16; i < 80; i++) {
        let h = WH[i - 15];
        let l = WL[i - 15];
        const s0h = ((h >>> 1) | (l << 31)) ^ ((h >>> 8) | (l << 24)) ^ (h >>> 7);
        const s0l = ((l >>> 1) | (h << 31)) ^ ((l >>> 8) | (h << 24)) ^ ((l >>> 7) | (h << 25));
        h = WH[i - 2];
        l = WL[i - 2];
        const s1h = ((h >>> 19) | (l << 13)) ^ ((l >>> 29) | (h << 3)) ^ (h >>> 6);
        const s1l = ((l >>> 19) | (h << 13)) ^ ((h >>> 29) | (l << 3)) ^ ((l >>> 6) | (h << 26));
        const sum = (s0l >>> 0) + (s1l >>> 0) + (WL[i - 7] >>> 0) + (WL[i - 16] >>> 0);
        WL[i] = sum | 0;
        WH[i] = (s0h + s1h + WH[i - 7] + WH[i - 16] + over(sum)) | 0;
      }
      let [ah, al, bh, bl, ch, cl, dh, dl, eh, el, fh, fl, gh, gl, hh, hl] = H;
      for (let i = 0; i < 80; i++) {
        const s1h = ((eh >>> 14) | (el << 18)) ^ ((eh >>> 18) | (el << 14)) ^ ((el >>> 9) | (eh << 23));
        const s1l = ((el >>> 14) | (eh << 18)) ^ ((el >>> 18) | (eh << 14)) ^ ((eh >>> 9) | (el << 23));
        const one = (hl >>> 0) + (s1l >>> 0) + (((el & fl) ^ (~el & gl)) >>> 0) + (KL[i] >>> 0) + (WL[i] >>> 0);
        const t1l = one | 0;
        const t1h = (hh + s1h + ((eh & fh) ^ (~eh & gh)) + KH[i] + WH[i] + over(one)) | 0;
        const s0h = ((ah >>> 28) | (al << 4)) ^ ((al >>> 2) | (ah << 30)) ^ ((al >>> 7) | (ah << 25));
        const s0l = ((al >>> 28) | (ah << 4)) ^ ((ah >>> 2) | (al << 30)) ^ ((ah >>> 7) | (al << 25));
        const two = (s0l >>> 0) + (((al & bl) ^ (al & cl) ^ (bl & cl)) >>> 0);
        const t2h = (s0h + ((ah & bh) ^ (ah & ch) ^ (bh & ch)) + over(two)) | 0;
        hh = gh;
        hl = gl;
        gh = fh;
        gl = fl;
        fh = eh;
        fl = el;
        const e = (dl >>> 0) + (t1l >>> 0);
        el = e | 0;
        eh = (dh + t1h + over(e)) | 0;
        dh = ch;
        dl = cl;
        ch = bh;
        cl = bl;
        bh = ah;
        bl = al;
        const a = (t1l >>> 0) + ((two | 0) >>> 0);
        al = a | 0;
        ah = (t1h + t2h + over(a)) | 0;
      }
      const now = [ah, al, bh, bl, ch, cl, dh, dl, eh, el, fh, fl, gh, gl, hh, hl];
      for (let i = 0; i < 16; i += 2) {
        const sum = (H[i + 1] >>> 0) + (now[i + 1] >>> 0);
        H[i + 1] = sum | 0;
        H[i] = (H[i] + now[i] + over(sum)) | 0;
      }
    }
    const out = new DataView(new ArrayBuffer(64));
    H.forEach((x, i) => out.setInt32(i * 4, x));
    return new Uint8Array(out.buffer).slice(0, size);
  }
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  IG.hash.sha512 = (s) => hex(sha2(s, H512, 64));
  IG.hash.sha384 = (s) => hex(sha2(s, H384, 48));

  /* ---------------------------------------------------------------- crypt(3) */
  const LETTERS = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const raw = (name) => (b) => Uint8Array.from(IG.hash[name](b).match(/../g), (x) => parseInt(x, 16));
  const joined = (...parts) => {
    const all = parts.map(bytesOf);
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of all) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  /** `b` again and again until there are `n` bytes. */
  const filled = (b, n) => Uint8Array.from({ length: n }, (_, i) => b[i % b.length]);
  /** Three bytes at a time as four letters, the lowest six bits first; the last group may be shorter. */
  const letters = (b, order) =>
    order
      .map((group) => {
        let v = group.reduce((n, i) => (n << 8) | b[i], 0);
        let s = "";
        for (let i = 0; i <= group.length; i++) {
          s += LETTERS[v & 63];
          v >>>= 6;
        }
        return s;
      })
      .join("");
  const ORDER = { 6: [], 5: [], 1: [[0, 6, 12], [1, 7, 13], [2, 8, 14], [3, 9, 15], [4, 10, 5], [11]] }; // prettier-ignore
  for (let i = 0, t = [0, 21, 42]; i < 21; i++, t = [t[1] + 1, t[2] + 1, t[0] + 1]) ORDER[6].push(t);
  ORDER[6].push([63]);
  for (let i = 0, t = [0, 10, 20]; i < 10; i++, t = [t[2] + 1, t[0] + 1, t[1] + 1]) ORDER[5].push(t);
  ORDER[5].push([31, 30]);

  /** $5$ and $6$ (Ulrich Drepper's method). */
  function shaCrypt(key, salt, how, rounds) {
    const digest = how === "6" ? (b) => sha2(b, H512, 64) : raw("sha256");
    const n = key.length;
    const b = digest(joined(key, salt, key));
    const parts = [key, salt, filled(b, n)];
    for (let k = n; k > 0; k >>= 1) parts.push(k & 1 ? b : key);
    let a = digest(joined(...parts));
    const p = filled(digest(filled(key, n * n)), n);
    const s = filled(digest(filled(salt, salt.length * (16 + a[0]))), salt.length);
    for (let i = 0; i < rounds; i++) a = digest(joined(i % 2 ? p : a, i % 3 ? s : "", i % 7 ? p : "", i % 2 ? a : p));
    return letters(a, ORDER[how]);
  }
  /** $1$ and Apache's $apr1$ */
  function md5Crypt(key, salt, magic) {
    const digest = raw("md5");
    const n = key.length;
    const parts = [key, magic, salt, filled(digest(joined(key, salt, key)), n)];
    for (let k = n; k > 0; k >>= 1) parts.push(k & 1 ? new Uint8Array(1) : key.slice(0, 1));
    let a = digest(joined(...parts));
    for (let i = 0; i < 1000; i++)
      a = digest(joined(i % 2 ? key : a, i % 3 ? salt : "", i % 7 ? key : "", i % 2 ? a : key));
    return letters(a, ORDER[1]);
  }

  /* The hash of a password. setting: the method and the salt ("$6$abc"), or a whole hash: the same one comes out when
   * the password is right. null: no such method. */
  IG.crypt = function (password, setting) {
    const key = bytesOf(password);
    let m = /^\$([56])\$(?:rounds=(\d+)\$)?([^$]*)/.exec(setting);
    if (m) {
      const salt = m[3].slice(0, 16);
      const rounds = m[2] === undefined ? 5000 : Math.min(Math.max(Number(m[2]), 1000), 200000);
      const told = m[2] === undefined ? "" : `rounds=${rounds}$`;
      return `$${m[1]}$${told}${salt}$${shaCrypt(key, bytesOf(salt), m[1], rounds)}`;
    }
    m = /^(\$(?:1|apr1)\$)([^$]*)/.exec(setting);
    if (m) return `${m[1]}${m[2].slice(0, 8)}$${md5Crypt(key, bytesOf(m[2].slice(0, 8)), m[1])}`;
    m = /^\$y\$[^$]+\$[^$]*/.exec(setting);
    if (!m) return null;
    const b = sha2(joined(m[0], "$", key), H512, 64);
    return `${m[0]}$${Array.from(b.slice(0, 43), (x, i) => LETTERS[x & (i === 42 ? 15 : 63)]).join("")}`;
  };
  /** The method and a new salt. how: "6", "5", "1", "apr1", "y" */
  IG.cryptSalt = (how) => {
    const some = (n) => Array.from({ length: n }, () => LETTERS[Math.floor(IG.util.random() * 64)]).join("");
    return how === "y" ? `$y$j9T$${some(21)}/` : `$${how}$${some(/^[56]$/.test(how) ? 16 : 8)}`;
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
