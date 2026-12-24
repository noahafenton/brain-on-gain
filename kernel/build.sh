#!/bin/sh
# Builds site/kernel-wasm.js from kernel/kernel.c: the solver's per-step loop as WebAssembly, written into a script as
# base64 so pages and workers load it without a fetch. Needs clang and wasm-ld (the lld package). CI checks the
# committed file matches (tests/test_kernel.py).
set -e
cd "$(dirname "$0")"
clang --target=wasm32 -msimd128 -O3 -nostdlib -fno-builtin -Wl,--no-entry \
  -Wl,--export=reset -Wl,--export=grab -Wl,--export=used -Wl,--export=setup -Wl,--export=steps -Wl,--export=finish \
  -Wl,--export=counted_iterations -Wl,--export=counted_railed -Wl,--export=math_test -Wl,--initial-memory=1048576 -Wl,-z,stack-size=65536 \
  -o kernel.wasm kernel.c
python3 - <<'PY'
import base64, hashlib
data = open("kernel.wasm", "rb").read()
src = hashlib.sha256(open("kernel.c", "rb").read()).hexdigest()[:16]
open("../site/kernel-wasm.js", "w").write(
    "/* The solver's per-step loop, compiled to WebAssembly from kernel/kernel.c by kernel/build.sh. Don't edit: rebuild.\n"
    f"   Source {src}, {len(data)} bytes. */\n"
    f'(function (root) {{ root.KERNEL_WASM = "{base64.b64encode(data).decode()}"; }})(typeof self !== "undefined" ? self : this);\n'
    'if (typeof module !== "undefined") module.exports = (typeof self !== "undefined" ? self : this).KERNEL_WASM;\n')
PY
rm kernel.wasm
