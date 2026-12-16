#!/bin/sh
# wasm/corelab-jq.wasm を作り直す（CI は同じ手順で作って、コミットされたものと 1 バイトも違わないか確かめる）。
# 要るもの: rustup（版と wasm32 ターゲットは rust-toolchain.toml が入れる）。
set -eu
cd "$(dirname "$0")"
CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
# パニック時のファイル名に入る、マシンごとに違う場所を消す（どこで作っても同じバイト列にする）
RUSTFLAGS="--remap-path-prefix=$CARGO_HOME/registry/src=/cargo --remap-path-prefix=$(pwd)=/src" \
  cargo build --locked --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/corelab_jq.wasm ../corelab-jq.wasm
ls -l ../corelab-jq.wasm
