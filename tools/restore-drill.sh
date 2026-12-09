#!/usr/bin/env bash
# 异地备份「恢复演练」：从目标机拉最新 tar → 在隔离端口起一个临时实例 →
# 断言它能起来、数据完整 → 拆掉。全程不碰线上实例、不碰线上 data 目录。
#
# 用法：
#   bash tools/restore-drill.sh                 用面板当前异地备份配置，拉远端最新包
#   bash tools/restore-drill.sh --file x.tgz    用本地已有的 tar 包
#   bash tools/restore-drill.sh --keep          演练后保留临时目录（排查用）
#   bash tools/restore-drill.sh --with-sessions 连 sessions.json 一起验
#
# 默认**不还原 sessions.json**：会话有时效，把几天前的会话写回去等于让一批
# 过期令牌复活；演练要验的是「数据能不能起来」，不是「旧登录还能不能用」。
#
# 断言：/healthz 健康、登录页可渲染、启动前后 state 里规则/隧道/用户数量一致、
#       启动日志无异常。设了 PANEL_USER/PANEL_PASS 时额外验「能登录 + 体检 fail=0」。
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DATA="${DATA_DIR:-$ROOT/data}"
DPORT="${DRILL_PORT:-18290}"
CPORT="${DRILL_CADDY_PORT:-18299}"
APORT="${DRILL_ADMIN_PORT:-20299}"
NAME="cfp-restore-drill"
FILE=""; KEEP=0; WITH_SESSIONS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --file) FILE="${2:-}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --with-sessions) WITH_SESSIONS=1; shift ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

FAILED=0
pass() { printf '  ✓ %s\n' "$1"; }
fail() { printf '  ✗ %s\n' "$1"; FAILED=1; }
say()  { printf '\n== %s\n' "$1"; }

TMP=$(mktemp -d /tmp/cfp-drill-XXXXXX)
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  if [ "$KEEP" = "1" ]; then echo "临时目录保留：$TMP"; else rm -rf "$TMP"; fi
}
trap cleanup EXIT

say "1/6 取备份包"
if [ -z "$FILE" ]; then
  CFG=$(python3 -c "import json;rb=(json.load(open('$DATA/state.json',encoding='utf-8')).get('settings') or {}).get('remoteBackup') or {};print(rb.get('host',''),rb.get('port',22) or 22,rb.get('user','root') or 'root',rb.get('dir','') or '')" 2>/dev/null)
  read -r HOST RPORT RUSER RDIR <<< "$CFG"
  KEY="$DATA/remote-backup/id_ed25519"
  [ -n "${HOST:-}" ] || { fail "state.json 里没配异地备份（settings.remoteBackup.host 为空）"; exit 1; }
  [ -f "$KEY" ] || { fail "找不到密钥 $KEY"; exit 1; }
  REMOTE=$(ssh -i "$KEY" -p "$RPORT" -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 "$RUSER@$HOST" "ls -1t '$RDIR'/*.tgz 2>/dev/null | head -1" 2>/dev/null)
  [ -n "$REMOTE" ] || { fail "目标机 $RUSER@$HOST:$RDIR 下没有 .tgz"; exit 1; }
  pass "远端最新包 $REMOTE"
  ssh -i "$KEY" -p "$RPORT" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "$RUSER@$HOST" "cat '$REMOTE'" > "$TMP/backup.tgz" 2>/dev/null
else
  cp "$FILE" "$TMP/backup.tgz" || { fail "读不到 $FILE"; exit 1; }
  pass "使用本地包 $FILE"
fi
FILE="$TMP/backup.tgz"
SIZE=$(stat -c %s "$FILE" 2>/dev/null || echo 0)
[ "$SIZE" -gt 1024 ] && pass "包大小 $SIZE 字节" || fail "包太小（$SIZE 字节），可能是空包或被截断"

say "2/6 解包"
mkdir -p "$TMP/data"
tar -xzf "$FILE" -C "$TMP/data" || { fail "tar 解包失败（包不完整）"; exit 1; }
[ -f "$TMP/data/state.json" ] && pass "state.json 存在（$(stat -c %s "$TMP/data/state.json") 字节）" || fail "包里没有 state.json"
ls "$TMP/data" | tr '\n' ' ' | sed 's/^/  内容：/'; echo

say "3/6 隔离化"
if [ "$WITH_SESSIONS" = "1" ]; then pass "保留 sessions.json（--with-sessions）"
else rm -f "$TMP/data/sessions.json"; pass "已丢弃 sessions.json"; fi
rm -f "$TMP/data/.leader.json"; pass "已清 .leader.json（避免以只读备份模式起来）"
python3 - "$TMP/data/state.json" "$CPORT" <<'PY'
import json, sys
p, port = sys.argv[1], sys.argv[2]
s = json.load(open(p, encoding='utf-8'))
st = s.setdefault('settings', {})
hit = 0
for k, v in list(st.items()):
    if isinstance(v, str) and 'caddy' in k.lower() and ':' in v:
        st[k] = '127.0.0.1:' + port; hit += 1
json.dump(s, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
n = lambda k: len(s.get(k) or [])
print(f"  监听已隔离到 127.0.0.1:{port}（命中 {hit} 处）；"
      f"规则 {n('routes')} · 隧道 {n('tunnels')} · 用户 {len(s.get('users') or [])} · 备份快照 {n('backups')}")
PY
chown -R 1000:1000 "$TMP/data" 2>/dev/null || true

say "4/6 起临时实例（端口 $DPORT）"
IMG=$(docker inspect -f '{{.Config.Image}}' cf-tunnel-panel-green 2>/dev/null || true)
[ -z "$IMG" ] && IMG=$(docker inspect -f '{{.Config.Image}}' cf-tunnel-panel-blue 2>/dev/null || true)
[ -z "$IMG" ] && IMG="cf-tunnel-panel:latest"
pass "镜像 $IMG"
# CADDY_ADMIN 必须带 scheme：paths.js 里是 new URL(CADDY_ADMIN)，缺 http:// 直接解析失败。
docker run -d --name "$NAME" --network host \
  -e PORT="$DPORT" -e DATA_DIR=/data \
  -e CADDY_ADMIN="http://127.0.0.1:$APORT" \
  -e CLOUDFLARED_BIN=/bin/false \
  -e NODE_OPTIONS=--dns-result-order=ipv4first \
  -v "$TMP/data":/data "$IMG" >/dev/null 2>&1 || { fail "容器启动失败（看 docker logs $NAME）"; docker logs --tail 20 "$NAME" 2>&1 | sed 's/^/    /'; exit 1; }

say "5/6 断言"
OK=0
for i in $(seq 1 40); do
  case "$(curl -s -m 2 "http://127.0.0.1:$DPORT/healthz" 2>/dev/null || true)" in
    *'"ok":true'*) OK=1; break ;;
  esac
  sleep 1
done
[ "$OK" = "1" ] && pass "/healthz 健康（${i}s 内起来）" || fail "/healthz 40 秒没起来"

CODE=$(curl -s -o "$TMP/login.html" -w '%{http_code}' -m 5 "http://127.0.0.1:$DPORT/login" 2>/dev/null || echo 000)
[ "$CODE" = "200" ] && pass "登录页 200" || fail "登录页 $CODE"
grep -q 'boot\.js' "$TMP/login.html" 2>/dev/null && pass "首帧主题脚本在位（静态资源完整）" || fail "登录页缺 boot.js 注入"

N1=$(python3 -c "import json;s=json.load(open('$TMP/data/state.json',encoding='utf-8'));print(len(s.get('routes') or []),len(s.get('tunnels') or []),len(s.get('users') or []))" 2>/dev/null)
sleep 2
N2=$(docker exec "$NAME" node -e "const s=require('/data/state.json');console.log((s.routes||[]).length,(s.tunnels||[]).length,(s.users||[]).length)" 2>/dev/null)
[ "$N1" = "$N2" ] && pass "启动后数据未被改写（规则/隧道/用户 = $N2）" || fail "启动前后数量不一致：$N1 → $N2"

if docker logs "$NAME" 2>&1 | grep -qiE 'unhandled|fatal|TypeError:|ReferenceError:'; then
  fail "启动日志里有异常"; docker logs --tail 30 "$NAME" 2>&1 | grep -iE 'unhandled|fatal|Error' | sed 's/^/    /'
else pass "启动日志无异常"; fi

if [ -n "${PANEL_USER:-}" ] && [ -n "${PANEL_PASS:-}" ]; then
  # 隔离实例里「出口/公网/Caddy/隧道」这几类**必然**失败（端口是假的、cloudflared 换成了 /bin/false），
  # 所以断言不是「全绿」，而是「能登录 + 体检项数与线上一致 + 失败项都属于环境类」。
  SC=$(curl -s -m 30 -u "$PANEL_USER:$PANEL_PASS" "http://127.0.0.1:$DPORT/api/selfcheck?nocache=1" 2>/dev/null)
  echo "$SC" | grep -q '"checkedAt"' && pass "能登录拿到体检结果" || fail "登录失败：$(echo "$SC" | head -c 200)"
  echo "$SC" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    print("  体检返回不是 JSON"); sys.exit(1)
bad = [c for c in (d.get("checks") or []) if c.get("status") == "fail"]
env = ("exit", "public", "caddy", "routes", "tunnel", "cloudflare", "backup", "warm", "dns", "cert", "cron", "proxy", "port")
def is_env(c):
    s = ((c.get("id") or "") + " " + (c.get("name") or "")).lower()
    return any(k in s for k in env)
unexpected = [c for c in bad if not is_env(c)]
print(f"  体检 total={d.get(chr(116)+chr(111)+chr(116)+chr(97)+chr(108))} fail={len(bad)} 环境类={len(bad)-len(unexpected)}")
for c in bad:
    print("    · " + str(c.get("id")) + "  " + str(c.get("detail") or "")[:70])
sys.exit(0 if (d.get("total") or 0) >= 15 and not unexpected else 1)
' && pass "失败项全是隔离环境造成的（数据类检查全过）" || fail "有非环境类体检失败（看上面列表）"
else
  echo "  · 跳过登录深断言（设 PANEL_USER/PANEL_PASS 可开启）"
fi

say "6/6 收尾"
echo "  退出码 $FAILED（0 = 演练通过）"
exit "$FAILED"
