#!/usr/bin/env bash
# 纯函数单测：不需要面板实例、不需要网络、不写真实 data 目录，几秒跑完。
# 由 tools/check.sh 调用；也可单独跑： ./tools/unit.sh
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="$ROOT/tools/node.sh"
fail=0
for f in test/unit-*.test.mjs; do
  [ -e "$f" ] || continue
  printf '   · %s\n' "$f"
  if ! bash "$NODE" --test "$f"; then fail=1; fi
done
if [ "$fail" != 0 ]; then printf '   有单测未通过\n' >&2; fi
exit "$fail"
