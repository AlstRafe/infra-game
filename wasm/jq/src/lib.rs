//! CoreLab の端末の `jq` 本体。jaq（Rust で書かれた jq）を WebAssembly にして、
//! js/cmd/jq-wasm.js から同期で呼ぶ。
//!
//! 呼び方: `alloc` で入力用の場所をもらい、フィルタ・入力・--arg の JSON を書き込み、
//! `run` を呼ぶ。戻り値は jq と同じ終了コード。出力は `out_ptr`/`out_len`
//! （先頭が標準出力、末尾 `err_len` バイトが標準エラー）。
//!
//! 無限ループ対策: 確保のたびに数を数え、一定回数ごとにホストの `now_ms` を読んで
//! 締め切りを過ぎたら trap する（JS 側で RuntimeError として受けてインスタンスを作り直す）。
//! メモリも上限を超えたら trap する。

use core::alloc::{GlobalAlloc, Layout};
use core::cell::UnsafeCell;
use core::fmt::Write as _;
use std::alloc::System;

use jaq_core::load::{Arena, File, Loader};
use jaq_core::{Compiler, Ctx, Vars, data, unwrap_valr};
use jaq_json::{Val, read, write};

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    /// ホストの時計（ミリ秒）。
    fn now_ms() -> f64;
}

/// 1 回の実行に使ってよい時間とメモリ。
const TIME_LIMIT_MS: f64 = 2000.0;
const MEMORY_LIMIT: usize = 256 << 20;
/// 標準出力の上限（これを超えたら止めて知らせる）。
const OUTPUT_LIMIT: usize = 1 << 20;

/// wasm は 1 スレッドなので、ただの数で足りる。
struct Guard {
    deadline: UnsafeCell<f64>,
    allocs: UnsafeCell<u32>,
    live: UnsafeCell<usize>,
}
unsafe impl Sync for Guard {}

static GUARD: Guard = Guard {
    deadline: UnsafeCell::new(f64::INFINITY),
    allocs: UnsafeCell::new(0),
    live: UnsafeCell::new(0),
};

struct Limited;

unsafe impl GlobalAlloc for Limited {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        unsafe {
            let live = &mut *GUARD.live.get();
            *live += layout.size();
            if *live > MEMORY_LIMIT {
                core::arch::wasm32::unreachable();
            }
            let n = &mut *GUARD.allocs.get();
            *n = n.wrapping_add(1);
            if *n & 0x3ff == 0 && now_ms() > *GUARD.deadline.get() {
                core::arch::wasm32::unreachable();
            }
            System.alloc(layout)
        }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe {
            *GUARD.live.get() -= layout.size();
            System.dealloc(ptr, layout)
        }
    }
}

#[global_allocator]
static ALLOC: Limited = Limited;

static mut OUT: Vec<u8> = Vec::new();
static mut ERR_LEN: usize = 0;

/// JS が書き込む場所を確保する。
#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    core::mem::forget(v);
    p
}

/// `alloc` で確保した場所を返す。
///
/// # Safety
/// `ptr` と `len` は `alloc(len)` が返したものと同じで、一度だけ返すこと。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    unsafe { drop(Vec::from_raw_parts(ptr, 0, len.max(1))) }
}

#[unsafe(no_mangle)]
pub extern "C" fn out_ptr() -> *const u8 {
    unsafe { (*core::ptr::addr_of!(OUT)).as_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn out_len() -> usize {
    unsafe { (*core::ptr::addr_of!(OUT)).len() }
}

#[unsafe(no_mangle)]
pub extern "C" fn err_len() -> usize {
    unsafe { ERR_LEN }
}

/// 出力の形（JS の jq オプションから）。
const RAW: u32 = 1; // -r
const COMPACT: u32 = 2; // -c
const SORT: u32 = 4; // -S
const JOIN: u32 = 8; // -j
const NULL_INPUT: u32 = 16; // -n
const EXIT_STATUS: u32 = 32; // -e
const TAB: u32 = 64; // --tab
const SLURP: u32 = 128; // -s

fn bytes<'a>(p: *const u8, n: usize) -> &'a [u8] {
    if n == 0 {
        &[]
    } else {
        unsafe { core::slice::from_raw_parts(p, n) }
    }
}

/// jq を 1 回動かす。`args` は `{"名前": 値, ...}` の JSON（--arg / --argjson）。
#[unsafe(no_mangle)]
pub extern "C" fn run(
    filter_ptr: *const u8,
    filter_len: usize,
    input_ptr: *const u8,
    input_len: usize,
    args_ptr: *const u8,
    args_len: usize,
    flags: u32,
    indent: u32,
) -> i32 {
    unsafe {
        *GUARD.deadline.get() = now_ms() + TIME_LIMIT_MS;
    }
    let filter = String::from_utf8_lossy(bytes(filter_ptr, filter_len)).into_owned();
    let input = bytes(input_ptr, input_len).to_vec();
    let args = bytes(args_ptr, args_len).to_vec();
    let mut out = String::new();
    let mut err = String::new();
    let code = jq(&filter, &input, &args, flags, indent, &mut out, &mut err);
    unsafe {
        *GUARD.deadline.get() = f64::INFINITY;
        let o = &mut *core::ptr::addr_of_mut!(OUT);
        o.clear();
        o.shrink_to(1 << 16);
        o.extend_from_slice(out.as_bytes());
        o.extend_from_slice(err.as_bytes());
        ERR_LEN = err.len();
    }
    code
}

fn jq(
    filter: &str,
    input: &[u8],
    args: &[u8],
    flags: u32,
    indent: u32,
    out: &mut String,
    err: &mut String,
) -> i32 {
    // --arg / --argjson
    let mut names = Vec::new();
    let mut values = Vec::new();
    if !args.is_empty() {
        match read::parse_single(args) {
            Ok(Val::Obj(m)) => {
                for (k, v) in m.iter() {
                    if let Val::TStr(s) | Val::BStr(s) = k {
                        names.push(format!("${}", String::from_utf8_lossy(s)));
                        values.push(v.clone());
                    }
                }
            }
            _ => {
                err.push_str("jq: error: bad --arg/--argjson\n");
                return 2;
            }
        }
    }
    let arena = Arena::default();
    let defs = jaq_core::defs()
        .chain(jaq_std::defs())
        .chain(jaq_json::defs());
    let funs = jaq_core::funs()
        .chain(jaq_std::funs())
        .chain(jaq_json::funs());
    let loader = Loader::new(defs);
    let code = format!("{PRELUDE}{filter}");
    let modules = match loader.load(
        &arena,
        File {
            code: code.as_str(),
            path: (),
        },
    ) {
        Ok(m) => m,
        Err(errs) => {
            for (_, e) in errs {
                match e {
                    jaq_core::load::Error::Io(v) => v.iter().for_each(|(_, m)| {
                        let _ = writeln!(err, "jq: error: {m}");
                    }),
                    jaq_core::load::Error::Lex(v) => v.iter().for_each(|(exp, at)| {
                        let _ = writeln!(
                            err,
                            "jq: error: syntax error, expected {} at `{}`",
                            exp.as_str(),
                            near(at)
                        );
                    }),
                    jaq_core::load::Error::Parse(v) => v.iter().for_each(|(exp, at)| {
                        let _ = writeln!(
                            err,
                            "jq: error: syntax error, expected {} at `{}`",
                            exp.as_str(),
                            near(at)
                        );
                    }),
                }
            }
            err.push_str("jq: 1 compile error\n");
            return 3;
        }
    };
    let names_ref: Vec<&str> = names.iter().map(String::as_str).collect();
    let compiled = Compiler::default()
        .with_funs(funs)
        .with_global_vars(names_ref.iter().copied())
        .compile(modules);
    let filter = match compiled {
        Ok(f) => f,
        Err(errs) => {
            for (_, v) in errs {
                for (name, what) in v {
                    let _ = writeln!(err, "jq: error: {name} is not defined ({})", what.as_str());
                }
            }
            err.push_str("jq: 1 compile error\n");
            return 3;
        }
    };

    // 入力（空白区切りの JSON をいくつでも）
    let mut docs = Vec::new();
    let mut parse_err = None;
    if flags & NULL_INPUT == 0 || flags & SLURP != 0 {
        for v in read::parse_many(input) {
            match v {
                Ok(v) => docs.push(v),
                Err(e) => {
                    parse_err = Some(e.to_string());
                    break;
                }
            }
        }
    }
    if flags & SLURP != 0 {
        let all: Val = docs.drain(..).collect();
        docs.push(all);
    }
    if flags & NULL_INPUT != 0 {
        docs.clear();
        docs.push(Val::Null);
    }

    let pp = write::Pp {
        indent: if flags & COMPACT != 0 {
            None
        } else if flags & TAB != 0 {
            Some("\t".to_string())
        } else {
            Some(" ".repeat(indent.min(7) as usize))
        },
        sort_keys: flags & SORT != 0,
        sep_space: flags & COMPACT == 0,
        ..write::Pp::default()
    };
    let mut code = 0;
    let mut last: Option<bool> = None;
    'docs: for doc in docs {
        let ctx = Ctx::<data::JustLut<Val>>::new(&filter.lut, Vars::new(values.iter().cloned()));
        for r in filter.id.run((ctx, doc)).map(unwrap_valr) {
            match r {
                Ok(v) => {
                    last = Some(!matches!(v, Val::Null | Val::Bool(false)));
                    match &v {
                        Val::TStr(s) | Val::BStr(s) if flags & (RAW | JOIN) != 0 => {
                            out.push_str(&String::from_utf8_lossy(s))
                        }
                        _ => {
                            let mut buf = Vec::new();
                            let _ = write::write(&mut buf, &pp, 0, &v);
                            out.push_str(&String::from_utf8_lossy(&buf));
                        }
                    }
                    if flags & JOIN == 0 {
                        out.push('\n');
                    }
                    if out.len() > OUTPUT_LIMIT {
                        err.push_str("jq: error: output limit\n");
                        code = 5;
                        break 'docs;
                    }
                }
                Err(e) => {
                    let _ = writeln!(err, "jq: error (at <stdin>:0): {}", e);
                    code = 5;
                }
            }
        }
    }
    if let Some(e) = parse_err {
        let _ = writeln!(err, "jq: error (at <stdin>:0): {e}");
        return 2;
    }
    if code == 0 && flags & EXIT_STATUS != 0 {
        code = match last {
            None => 4,
            Some(true) => 0,
            Some(false) => 1,
        };
    }
    code
}

/// jq にあって jaq に無いもの（jq 1.8 と同じ結果になるよう定義）。
const PRELUDE: &str = r#"def @csv: if type != "array" then error("\(type) (\(tojson)) cannot be csv-formatted, only an array can be") else map(if type == "string" then "\"" + gsub("\""; "\"\"") + "\"" elif type == "null" then "" elif type == "array" or type == "object" then error("\(type) (\(tojson)) is not valid in a csv row") else tojson end) | join(",") end;
def @tsv: if type != "array" then error("\(type) (\(tojson)) cannot be tsv-formatted, only an array can be") else map(if type == "string" then gsub("\\\\"; "\\\\") | gsub("\t"; "\\t") | gsub("\n"; "\\n") | gsub("\r"; "\\r") elif type == "null" then "" elif type == "array" or type == "object" then error("\(type) (\(tojson)) is not valid in a tsv row") else tojson end) | join("\t") end;
"#;

/// エラーの位置の前後だけを見せる。
fn near(rest: &str) -> String {
    let s: String = rest.chars().take(12).collect();
    if s.is_empty() {
        "end of input".into()
    } else {
        s
    }
}
