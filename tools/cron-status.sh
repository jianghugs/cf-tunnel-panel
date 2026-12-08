#!/usr/bin/env bash
# 把宿主机 crontab 与各计划任务「最近一次写入时间 / 日志尾巴」写成一份快照，
# 供面板「监控 → 计划任务」展示。面板跑在容器里，看不到 /var/spool/cron，只能这样桥。
#
# 用法（cron）：*/5 * * * * /opt/cf-tunnel-panel/tools/cron-status.sh
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OPS="$ROOT/data/ops"
OUT="$OPS/cron-status.json"

mkdir -p "$OPS"
# 同 ops-agent.sh：日志归面板用户所有，避免面板 append 时静默失败
CRONLOG="$ROOT/data/logs/cron.log"
[ -f "$CRONLOG" ] || : >>"$CRONLOG"
chown 1000:1000 "$CRONLOG" 2>/dev/null || true

python3 - "$OUT" "$ROOT" <<'PY'
import json, os, subprocess, sys, time

out, root = sys.argv[1], sys.argv[2]
logdir = os.path.join(root, 'data', 'logs')

# 已知的计划任务：脚本名 / 人话说明 / 日志文件名
KNOWN = [
    ('git-snapshot.sh', '每 15 分钟给仓库打一次快照（未提交改动也能回溯）', 'git-snapshot.log'),
    ('prune-logs.sh', '每天 04:17 清理过期日志与旧快照', 'prune.log'),
    ('ops-agent.sh', '每分钟处理面板排队的一次性运维请求', 'ops-agent.log'),
    ('cron-status.sh', '每 5 分钟生成本快照', ''),
]

try:
    tab = subprocess.run(['crontab', '-l'], capture_output=True, text=True, timeout=5).stdout
except Exception:
    tab = ''

lines = [l.rstrip() for l in tab.splitlines() if l.strip() and not l.strip().startswith('#')]

entries = []
for script, desc, logname in KNOWN:
    schedule = ''
    for l in lines:
        if script in l:
            parts = l.split()
            if len(parts) >= 6:
                schedule = ' '.join(parts[:5])
            break
    size, mtime, tail = 0, None, []
    if logname:
        p = os.path.join(logdir, logname)
        if os.path.exists(p):
            size = os.path.getsize(p)
            mtime = int(os.path.getmtime(p) * 1000)
            try:
                with open(p, 'rb') as f:
                    f.seek(max(0, size - 4000))
                    raw = f.read().decode('utf-8', 'replace').splitlines()
                tail = raw[-8:]
            except Exception:
                tail = []
    entries.append({
        'job': script, 'desc': desc, 'schedule': schedule,
        'log': logname, 'logBytes': size, 'logMtime': mtime, 'tail': tail,
    })

last_run = {}
rp = os.path.join(root, 'data', 'ops', 'cron-run-result.json')
if os.path.exists(rp):
    try:
        with open(rp, encoding='utf-8') as f:
            last_run = json.load(f) or {}
    except Exception:
        last_run = {}

data = {
    'at': int(time.time() * 1000),
    'host': os.uname().nodename,
    'crontab': lines,
    'entries': entries,
    'lastRun': last_run,
}

tmp = out + '.tmp'
with open(tmp, 'w', encoding='utf-8') as f:
    json.dump(data, f, ensure_ascii=False, indent=1)
os.chmod(tmp, 0o644)
os.replace(tmp, out)
PY

chown 1000:1000 "$OUT" 2>/dev/null || true
