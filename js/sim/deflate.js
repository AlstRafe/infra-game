/* How small gzip and zip make a file: the method of gzip's deflate (lazy matching, Huffman trees with 15 bits at most),
 * counted and not written. The lab keeps the text itself; sizes and "52.2%" come from here. */
(function (IG) {
  "use strict";
  // for each level: a good match, one that is not improved, one that is long enough, how many places are tried
  const LEVEL = [, [4, 4, 8, 4], [4, 5, 16, 8], [4, 6, 32, 32], [4, 4, 16, 16], [8, 16, 32, 32], [8, 16, 128, 128], [8, 32, 128, 256], [32, 128, 258, 1024], [32, 258, 258, 4096]]; // prettier-ignore
  const FAR = 32768 - 262; // the longest distance
  const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  // the code of a length and of a distance, and how many bits come after it
  const LENGTH = new Uint8Array(259);
  const LENGTH_BITS = [];
  const DIST_BITS = [];
  const DIST_FROM = [];
  for (let code = 0, at = 3; code < 28; code++) {
    const extra = code < 8 ? 0 : (code >> 2) - 1;
    LENGTH_BITS.push(extra);
    for (let i = 0; i < 1 << extra; i++) LENGTH[at++] = code;
  }
  LENGTH[258] = 28;
  LENGTH_BITS.push(0);
  for (let code = 0, at = 1; code < 30; code++) {
    const extra = code < 4 ? 0 : (code >> 1) - 1;
    DIST_BITS.push(extra);
    DIST_FROM.push(at);
    at += 1 << extra;
  }
  const distCode = (d) => {
    if (d <= 4) return d - 1;
    const top = 31 - Math.clz32(d - 1);
    return 2 * top + (((d - 1) >> (top - 1)) & 1);
  };

  /** The lengths of the Huffman codes for these counts (none longer than max), as trees.c makes them. */
  function lengths(freq, max) {
    const count = freq.slice();
    const n = count.length;
    const depth = new Array(2 * n).fill(0);
    const up = [];
    const heap = [0]; // begins at 1
    let last = -1;
    for (let i = 0; i < n; i++) if (count[i]) heap.push((last = i));
    while (heap.length < 3) {
      const extra = last < 2 ? ++last : 0; // at least two codes
      count[extra] = 1;
      heap.push(extra);
    }
    const less = (a, b) => count[a] < count[b] || (count[a] === count[b] && depth[a] <= depth[b]);
    const down = (k) => {
      const v = heap[k];
      for (let j = k << 1; j < heap.length; j <<= 1) {
        if (j < heap.length - 1 && less(heap[j + 1], heap[j])) j++;
        if (less(v, heap[j])) break;
        heap[k] = heap[j];
        k = j;
      }
      heap[k] = v;
    };
    for (let k = (heap.length - 1) >> 1; k; k--) down(k);
    const order = []; // the two least frequent ones are joined, again and again
    let node = n;
    while (heap.length > 2) {
      const a = heap[1];
      const end = heap.pop();
      heap[1] = end;
      down(1);
      const b = heap[1];
      order.push(a, b);
      count[node] = count[a] + count[b];
      depth[node] = Math.max(depth[a], depth[b]) + 1;
      up[a] = up[b] = node;
      heap[1] = node++;
      down(1);
    }
    const bits = new Array(node).fill(0);
    const many = new Array(max + 1).fill(0);
    let over = 0;
    for (let i = order.length - 1; i >= 0; i--) {
      const x = order[i];
      bits[x] = Math.min(max, bits[up[x]] + 1);
      if (bits[up[x]] + 1 > max) over++;
      if (x < n) many[bits[x]]++;
    }
    if (over) {
      // too long ones were cut: others have to be longer
      for (; over > 0; over -= 2) {
        let len = max - 1;
        while (!many[len]) len--;
        many[len]--;
        many[len + 1] += 2;
        many[max]--;
      }
      const leaves = order.filter((x) => x < n);
      let k = 0;
      for (let len = max; len; len--) for (let i = 0; i < many[len]; i++) bits[leaves[k++]] = len;
    }
    return bits.slice(0, n);
  }

  /** What the description of the lengths needs: how often each of the 19 codes, and the bits behind them. */
  function runs(...trees) {
    const freq = new Array(19).fill(0);
    let extra = 0;
    for (const tree of trees) {
      let end = tree.length;
      while (end > 1 && !tree[end - 1]) end--;
      let prev = -1;
      let count = 0;
      let [max, min] = tree[0] ? [7, 4] : [138, 3];
      for (let i = 0; i < end; i++) {
        const cur = tree[i];
        const next = i + 1 < end ? tree[i + 1] : -2;
        if (++count < max && cur === next) continue;
        if (count < min) freq[cur] += count;
        else if (cur) {
          if (cur !== prev) freq[cur]++;
          freq[16]++;
          extra += 2;
        } else if (count <= 10) {
          freq[17]++;
          extra += 3;
        } else {
          freq[18]++;
          extra += 7;
        }
        count = 0;
        prev = cur;
        [max, min] = next === 0 ? [138, 3] : cur === next ? [6, 3] : [7, 4];
      }
    }
    return { freq, extra };
  }

  /** The bits of one block with these counts; raw: how many bytes it stands for. at: the bits before it. */
  function block(lit, dist, raw, at) {
    lit[256] = 1;
    let more = 0;
    for (let i = 0; i < 29; i++) more += lit[257 + i] * LENGTH_BITS[i];
    for (let i = 0; i < 30; i++) more += dist[i] * DIST_BITS[i];
    const sum = (freq, bits) => freq.reduce((n, x, i) => n + x * bits[i], 0);
    const L = lengths(lit, 15);
    const D = lengths(dist, 15);
    const r = runs(L, D);
    const B = lengths(r.freq, 7);
    let last = 18;
    while (last >= 3 && !B[ORDER[last]]) last--;
    const own = sum(lit, L) + sum(dist, D) + more + 14 + 3 * (last + 1) + sum(r.freq, B) + r.extra;
    const fixed = lit.reduce((n, x, i) => n + x * (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8), 0) + sum(dist, dist.map(() => 5)) + more; // prettier-ignore
    const [a, b] = [(own + 10) >> 3, (fixed + 10) >> 3];
    if (raw + 4 <= Math.min(a, b)) return Math.ceil((at + 3) / 8) * 8 - at + 32 + raw * 8;
    return 3 + (b <= a ? fixed : own);
  }

  /** How many bytes deflate makes of these. */
  function deflated(data, level = 6) {
    const [good, lazy, nice, chain] = LEVEL[level] || LEVEL[6];
    const size = data.length;
    const head = new Int32Array(32768).fill(-1);
    const prev = new Int32Array(32768).fill(-1);
    let lit = new Array(286).fill(0);
    let dist = new Array(30).fill(0);
    let [symbols, matches, from, bits] = [0, 0, 0, 0];
    let base = 0; // where the window begins: what stands there is never found
    let pos = 0;
    let found = 0; // where the last match begins
    const insert = (p) => {
      if (p + 2 >= size) return -1;
      const h = ((data[p] << 10) ^ (data[p + 1] << 5) ^ data[p + 2]) & 32767;
      const was = head[h];
      prev[p & 32767] = was;
      head[h] = p;
      return was;
    };
    const slide = () => {
      if (pos - base >= 32768 + FAR && size > base + 65536) base += 32768;
    };
    const flush = () => {
      bits += block(lit, dist, pos - from, bits);
      lit = new Array(286).fill(0);
      dist = new Array(30).fill(0);
      [symbols, matches, from] = [0, 0, pos];
    };
    /* counts one symbol; true: the block ends here */
    const tally = (d, len) => {
      if (d) {
        lit[257 + LENGTH[len]]++;
        dist[distCode(d)]++;
        matches++;
      } else lit[len]++;
      symbols++;
      if (level > 2 && !(symbols & 0xfff)) {
        let out = symbols * 8;
        for (let i = 0; i < 30; i++) out += dist[i] * (5 + DIST_BITS[i]);
        if (matches < symbols / 2 && Math.floor(out / 8) < (pos - from) / 2) return true;
      }
      return symbols === 32767 || matches === 32768;
    };
    const longest = (cur, before) => {
      let best = before;
      let tries = before >= good ? chain >> 2 : chain;
      const enough = Math.min(nice, size - pos);
      const limit = Math.max(pos - FAR, base);
      const most = Math.min(258, size - pos);
      do {
        if (data[cur + best] !== data[pos + best] || data[cur + best - 1] !== data[pos + best - 1] || data[cur] !== data[pos] || data[cur + 1] !== data[pos + 1]) continue; // prettier-ignore
        let len = 2;
        while (len < most && data[cur + len] === data[pos + len]) len++;
        if (len > best) {
          found = cur;
          best = len;
          if (len >= enough) break;
        }
      } while ((cur = prev[cur & 32767]) > limit && --tries);
      return Math.min(best, size - pos);
    };
    const near = (p) => p > base && pos - p <= FAR;
    if (level < 4) {
      while (pos < size) {
        slide();
        const at = insert(pos);
        const len = near(at) ? longest(at, 2) : 2;
        if (len < 3) {
          const end = tally(0, data[pos]);
          pos++;
          if (end) flush();
          continue;
        }
        const end = tally(pos - found, len);
        if (len <= lazy) for (let i = 1; i < len; i++) insert(pos + i);
        pos += len;
        if (end) flush();
      }
    } else {
      let len = 2;
      let waiting = false; // the byte before this one is not written yet
      while (pos < size) {
        slide();
        const at = insert(pos);
        const [before, was] = [len, found];
        len = 2;
        if (at >= 0 && before < lazy && near(at)) {
          len = longest(at, before);
          if (len === 3 && pos - found > 4096) len = 2;
        }
        if (before >= 3 && len <= before) {
          const end = tally(pos - 1 - was, before);
          for (let i = before - 2; i; i--) insert(++pos);
          waiting = false;
          len = 2;
          pos++;
          if (end) flush();
          continue;
        }
        if (waiting && tally(0, data[pos - 1])) flush();
        waiting = true;
        pos++;
      }
      if (waiting) tally(0, data[size - 1]);
    }
    flush();
    return Math.ceil(bits / 8);
  }
  IG.deflated = deflated;

  let TABLE;
  /** CRC-32 of these bytes, as gzip and zip write it. */
  IG.crc32 = (data) => {
    if (!TABLE) TABLE = Int32Array.from({ length: 256 }, (_, n) => {
      for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
      return n;
    }); // prettier-ignore
    let c = -1;
    for (const b of data) c = TABLE[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
