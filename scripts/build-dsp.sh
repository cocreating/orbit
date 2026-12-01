#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "Building orbit-dsp for wasm32-unknown-unknown (--release)..."
cargo build --manifest-path dsp/Cargo.toml --target wasm32-unknown-unknown --release

mkdir -p web/public
cp target/wasm32-unknown-unknown/release/orbit_dsp.wasm web/public/dsp.wasm

SIZE_BYTES=$(wc -c < web/public/dsp.wasm | tr -d ' ')
echo "Built web/public/dsp.wasm (${SIZE_BYTES} bytes)"
