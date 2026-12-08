#!/usr/bin/env bash
# 单测覆盖率（只统计被 test/unit-*.test.mjs 真正跑到的 4 个纯函数模块）
#
# 为什么只统计这 4 个：c8 只能看见「进程里被 require 过」的代码。
# 路由层 / HTTP 层 / 前端靠 test/api.test.mjs、test/dom.test.cjs、test/e2e-caddy.mjs 覆盖，
# 那三套跑的是独立进程与真浏览器，c8 数不到，硬算只会得到一个吓人的假数字。
set -euo pipefail
cd "$(dirname "$0")/.."

INCLUDE="--include=src/core/guard.js --include=src/core/hitstats.js --include=src/core/certwatch.js --include=src/core/auth.js"
CMD="npx --yes c8@10 --clean --reporter=text --reporter=json-summary --reports-dir=coverage $INCLUDE node --test test/unit-*.test.mjs"

if command -v node >/dev/null 2>&1 && command -v npx >/dev/null 2>&1; then
  exec sh -c "$CMD"
fi
echo "（本机没有 node/npx，改用 node:22-alpine 容器跑）"
rm -rf coverage
docker run --rm --network host -v "$PWD:/w" -w /w node:22-alpine sh -c "$CMD"
