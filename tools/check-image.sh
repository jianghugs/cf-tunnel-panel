#!/usr/bin/env bash
# 校验发布镜像里没有混进运行数据 / 数据库文件。
#
# 为什么要这道锁：
#   tools/monitoring/{grafana-data,prometheus-data,alertmanager-data} 是本机的监控运行数据
#   （grafana.db 含 admin 口令 hash 与盐、prometheus-data 是全部指标历史，合计 26MB）。
#   .gitignore 早就排除了它们，CI 构建（checkout 后）自然不含；
#   但本地发版是 `docker build .`，Dockerfile 又写着 `COPY tools ./tools` ——
#   全靠 .dockerignore 兜。而 release.sh --push-hub 推的正是本地构建产物，
#   一旦漏了就是把口令 hash 推到公开 Docker Hub。所以构建完立刻验一遍，不通过就别升级、别推。
#
# 用法：tools/check-image.sh <镜像>          # 返回 0 = 干净
set -u
IMG="${1:?用法: tools/check-image.sh <镜像>}"
fail=0

for d in grafana-data prometheus-data alertmanager-data; do
  if docker run --rm --entrypoint sh "$IMG" -c "test -e /app/tools/monitoring/$d" >/dev/null 2>&1; then
    echo "  ✗ 镜像里存在 /app/tools/monitoring/$d —— 这是运行数据，不该进镜像"
    fail=1
  fi
done

db="$(docker run --rm --entrypoint sh "$IMG" -c 'find /app -name "*.db" -o -name "*.sqlite" -o -name "*.sqlite3" 2>/dev/null | head -5' 2>/dev/null)"
if [ -n "$db" ]; then
  echo "  ✗ 镜像里出现数据库文件：$(echo "$db" | tr '\n' ' ')"
  fail=1
fi

size="$(docker image inspect "$IMG" --format '{{.Size}}' 2>/dev/null || echo 0)"
mb=$((size / 1024 / 1024))
if [ "$mb" -gt 520 ]; then
  echo "  ✗ 镜像 ${mb}MB 超过 520MB 上限（tools/ 又胖了？）"
  fail=1
fi

[ "$fail" -eq 0 ] && echo "  ✓ 镜像干净：无运行数据、无数据库文件（${mb}MB）"
exit "$fail"
