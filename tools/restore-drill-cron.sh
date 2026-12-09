#!/usr/bin/env bash
# 恢复演练周更包装：跑一次 tools/restore-drill.sh，把结论写成 data/restore-drill.json，
# 供面板「一键体检 → 备份恢复演练」和 Prometheus 的 cf_selfcheck_fails 读取。
#
# 为什么要有这个包装：restore-drill.sh 只是「能手动跑」，从没自动跑过 —— 那等于备份的
# 可用性全靠出事那天第一次验。挂到 cron 每周一次，红了面板和告警都会说话。
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DATA="${DATA_DIR:-$ROOT/data}"
OUT="$DATA/restore-drill.json"
LOGDIR="$DATA/logs"
LOG="$LOGDIR/restore-drill.log"
mkdir -p "$LOGDIR"

# 同一时刻只允许一个演练（它要起临时容器 + 占三个端口）
exec 9>"$DATA/.restore-drill.lock"
if ! flock -n 9; then
  echo "[$(date '+%F %T')] 上一次演练还在跑，跳过。"
  exit 0
fi

echo "[$(date '+%F %T')] ===== 开始恢复演练 =====" >> "$LOG"
START=$(date +%s)
TMPLOG=$(mktemp)
bash "$ROOT/tools/restore-drill.sh" > "$TMPLOG" 2>&1
CODE=$?
DUR=$(( $(date +%s) - START ))
cat "$TMPLOG" >> "$LOG"

# 只留最后几行摘要（够定位就行，不把整份日志塞进 state）
TAIL=$(tail -n 6 "$TMPLOG" | tr -d '"\\' | tr '\n' ' ' | sed 's/  */ /g' | cut -c1-240)
rm -f "$TMPLOG"

OK=false; [ "$CODE" -eq 0 ] && OK=true
AT=$(( $(date +%s) * 1000 ))
printf '{"at":%s,"ok":%s,"code":%s,"durSec":%s,"tail":"%s"}\n' "$AT" "$OK" "$CODE" "$DUR" "$TAIL" > "$OUT"
chown 1000:1000 "$OUT" 2>/dev/null || true
chown 1000:1000 "$LOG" 2>/dev/null || true

echo "[$(date '+%F %T')] 结束：ok=$OK code=$CODE 用时 ${DUR}s（结论已写 $OUT）" >> "$LOG"
exit "$CODE"
