/* The terminal's jq: jaq (a jq written in Rust, wasm/jq/) built to WebAssembly (wasm/corelab-jq.wasm).
 * It is fetched the first time a terminal opens (about 0.45 MB compressed); until it is ready, and in a
 * browser without WebAssembly, textproc.js's own jq subset answers instead.
 * The module runs synchronously; a filter that loops or eats memory is stopped inside the module (it traps
 * after 2 s or 256 MB) and a fresh instance replaces the broken one. */
(function (IG) {
  "use strict";
  // Bits of the run() flags argument; the same names as wasm/jq/src/lib.rs.
  const FLAG = { r: 1, c: 2, S: 4, j: 8, n: 16, e: 32, tab: 64, s: 128 };
  let module = null;
  let inst = null;
  let loading = null;

  function instantiate() {
    inst = new WebAssembly.Instance(module, { env: { now_ms: () => Date.now() } }).exports;
  }

  const J = (IG.jqWasm = {
    FLAG,
    /** Compiled and ready to run. */
    get ready() {
      return !!inst;
    },
    /** Use these bytes (tests read the file; the browser fetches it with start()). */
    use(bytes) {
      module = new WebAssembly.Module(bytes);
      instantiate();
    },
    /** Fetch and compile in the background, once. */
    start() {
      if (loading || inst || typeof fetch !== "function" || typeof WebAssembly !== "object") return loading;
      loading = fetch(new URL("wasm/corelab-jq.wasm", location.href))
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((b) => WebAssembly.compile(b))
        .then((m) => {
          module = m;
          instantiate();
        })
        .catch(() => {
          // offline or blocked: the JS subset stays in use; try again with the next terminal
          loading = null;
        });
      return loading;
    },
    /**
     * Run jq. args: {name: value} for --arg / --argjson. Returns {out, err, code}, or {stopped: true}
     * when the module had to be stopped (time, memory or output limit).
     */
    run(filter, input, args, flags, indent) {
      const enc = new TextEncoder();
      const dec = new TextDecoder();
      const parts = [filter, input, args ? JSON.stringify(args) : ""].map((s) => enc.encode(s));
      const ptrs = [];
      try {
        for (const p of parts) {
          const at = inst.alloc(p.length);
          new Uint8Array(inst.memory.buffer, at, p.length).set(p);
          ptrs.push(at);
        }
        const code = inst.run(
          ptrs[0],
          parts[0].length,
          ptrs[1],
          parts[1].length,
          ptrs[2],
          parts[2].length,
          flags,
          indent,
        );
        const bytes = new Uint8Array(inst.memory.buffer, inst.out_ptr(), inst.out_len());
        const errLen = inst.err_len();
        const res = {
          out: dec.decode(bytes.subarray(0, bytes.length - errLen)),
          err: dec.decode(bytes.subarray(bytes.length - errLen)),
          code,
        };
        ptrs.forEach((at, i) => inst.dealloc(at, parts[i].length));
        return res;
      } catch (e) {
        // a trap (limit reached, or stack overflow) leaves the instance's memory half-written: start a new one
        instantiate();
        if (e instanceof WebAssembly.RuntimeError || e instanceof RangeError) return { stopped: true };
        throw e;
      }
    },
  });
  // a script in a page: the browser's fetch; in Node (tests/) J.use() is called by hand
  if (typeof document !== "object") J.start = () => null;
})(IG);
