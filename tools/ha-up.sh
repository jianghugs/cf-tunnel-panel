#!/usr/bin/env bash
# HA 常驻：把 blue/green 两个槽位都拉起来，共享同一份 data/，一个 leader 一个 standby。
# 与 rolling-upgrade.sh 共用同一套容器名/端口/镜像约定；升级时配 --keep-old 保持常驻。
#
# 用法：
#   tools/ha-up.sh                # 干跑：只打印计划
#   tools/ha-up.sh --apply        # 真做：把缺的那一色补起来
#   tools/ha-up.sh --apply --upgrade <镜像>  # HA 常驻发版：逐色换新镜像，零中断
#
# 原理：
#   两色共享 data/，靠 .leader.json 租约决定谁是 leader；standby 只读、不跑 cloudflared。
#   leader 挂了 → Caddy 健康检查 2~4s 把读流量切到 standby → 15s 租约到期 standby 自动接管。
#   MOUNT_SRC 默认 0（纯镜像，与生产一致）；本地改代码调试才设 1（drift 会变 true）。
set -euo pipefail

BASE=${BASE:-cf-tunnel-panel}
BLUE_PORT=${BLUE_PORT:-8090}
GREEN_PORT=${GREEN_PORT:-8095}
DATA=${DATA:-$(cd "$(dirname "$0")/.." && pwd)/data}
SRC=${SRC:-$(cd "$(dirname "$0")/.." && pwd)}
IMAGE=${IMAGE:-cf-tunnel-panel:local}
CADDY_ADMIN=${CADDY_ADMIN:-http://127.0.0.1:20190}
CADDY_LISTEN=${CADDY_LISTEN:-127.0.0.1:8080}
UIDGID=${UIDGID:-1000:1000}
DOCKER_GID=${DOCKER_GID:-989}
READY_TIMEOUT=${READY_TIMEOUT:-60}
MOUNT_SRC=${MOUNT_SRC:-0}

APPLY=0; UPGRADE_TO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --upgrade) UPGRADE_TO="${2:?--upgrade 需要一个镜像参数}"; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '%s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
running() { [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null || echo false)" = "true" ]; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$@" || true; }
mode_of() { curl -s --max-time 3 "http://127.0.0.1:$1/healthz" | sed -n 's/.*"mode":"\([a-z]*\)".*/\1/p'; }
wait_mode() { # wait_mode <port> <want> <timeout>
  local port=$1 want=$2 t=$3 i=0
  while [ $i -lt "$t" ]; do
    [ "$(mode_of "$port")" = "$want" ] && return 0
    sleep 1; i=$((i+1))
  done
  return 1
}

[ -f "$SRC/src/server.js" ] || die "$SRC 里没有 src/server.js"
[ -d "$DATA" ] || die "数据目录 $DATA 不存在（用 DATA=… 指定）"

start_slot() { # start_slot <color> <port> <peerPort>
  local color=$1 port=$2 peer=$3
  local name="$BASE-$color"
  if running "$name"; then
    say "  $name（:$port）已在运行，跳过"
    return 0
  fi
  if ss -ltn 2>/dev/null | grep -q ":$port "; then
    die "槽位 :$port 已被占用（ss 能看到监听），先确认不是残留容器再跑"
  fi
  say "  启动 $name（:$port）"
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" \
    --log-opt max-size=20m \
    --log-opt max-file=3 \
    --network host --user "$UIDGID" --group-add "$DOCKER_GID" --restart unless-stopped \
    --memory 512m --pids-limit 512 \
    -e PORT="$port" -e LOG_STDOUT=1 -e TZ=Asia/Shanghai -e NODE_OPTIONS=--dns-result-order=ipv4first -e CADDY_RATELIMIT=1 -e PANEL_BIND=127.0.0.1 \
    -e CADDY_ADMIN="$CADDY_ADMIN" -e CADDY_LISTEN="$CADDY_LISTEN" \
    -e PANEL_INSTANCE="$color-$port-$(date +%s)" \
    -e PANEL_SLOT_PEERS="$peer" \
    --label com.docker.compose.project=cf-tunnel-panel \
    -v "$DATA:/data" -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v "$SRC/tools/monitoring/alertmanager/alertmanager.yml:/monitoring/alertmanager.yml" \
    $([ "$MOUNT_SRC" = "1" ] && echo "-v $SRC/src:/app/src:ro -v $SRC/tools:/app/tools:ro -v $SRC/package.json:/app/package.json:ro") \
    "$IMAGE" >/dev/null
}

upgrade_ha() { # upgrade_ha <新镜像> —— 先换 standby（无流量），再让 leader 退场，最后把旧 leader 槽位也换成新镜像
  local newimg=$1 lead_color="" lead_port="" sb_color="" sb_port=""
  for pair in "blue $BLUE_PORT" "green $GREEN_PORT"; do
    set -- $pair; local c=$1 p=$2
    if running "$BASE-$c"; then
      local m; m=$(mode_of "$p")
      if [ "$m" = "leader" ]; then lead_color=$c; lead_port=$p
      elif [ "$m" = "standby" ]; then sb_color=$c; sb_port=$p; fi
    fi
  done
  [ -n "$lead_color" ] || die "没找到 leader（先 tools/ha-up.sh --apply 拉起两色）"
  [ -n "$sb_color" ] || die "没找到 standby（先 tools/ha-up.sh --apply 拉起两色）"
  say "HA 逐色换镜像：leader=$BASE-$lead_color(:$lead_port)，standby=$BASE-$sb_color(:$sb_port)，新镜像 $newimg"

  say "== 1/3 旧 standby 退场，换新镜像 =="
  docker stop -t 1 "$BASE-$sb_color" >/dev/null 2>&1 || true
  docker rm -f "$BASE-$sb_color" >/dev/null 2>&1 || true
  IMAGE="$newimg" start_slot "$sb_color" "$sb_port" "$lead_port"
  if ! wait_mode "$sb_port" standby "$READY_TIMEOUT"; then
    docker logs --tail 30 "$BASE-$sb_color" 2>&1 || true
    die "新 standby 没在 ${READY_TIMEOUT}s 内就绪"
  fi
  say "新 standby 就绪（$BASE-$sb_color）"

  say "== 2/3 旧 leader 退场，新 standby 接管 =="
  docker stop -t 10 "$BASE-$lead_color" >/dev/null
  if ! wait_mode "$sb_port" leader 40; then
    say "接管失败，回滚：重启旧 leader"
    docker start "$BASE-$lead_color" >/dev/null || true
    die "新实例没接管，已尝试回滚（旧 leader 已重启）"
  fi
  say "新实例已接管（$BASE-$sb_color leader）"

  say "== 3/3 旧 leader 槽位也换新镜像，作为 standby 上线 =="
  docker rm -f "$BASE-$lead_color" >/dev/null 2>&1 || true
  IMAGE="$newimg" start_slot "$lead_color" "$lead_port" "$sb_port"
  if wait_mode "$lead_port" standby "$READY_TIMEOUT"; then
    say "$BASE-$lead_color 已作为 standby 上线"
  else
    docker logs --tail 30 "$BASE-$lead_color" 2>&1 || true
    say "警告：$BASE-$lead_color 没在 ${READY_TIMEOUT}s 内进入 standby（leader 仍是 $BASE-$sb_color）"
  fi
  say "完成。两色均已换新镜像：$BASE-$sb_color leader + $BASE-$lead_color standby"
}

say "== preflight =="
say "镜像 $IMAGE；数据目录 $DATA；MOUNT_SRC=$MOUNT_SRC"
say "计划：blue(:$BLUE_PORT) 与 green(:$GREEN_PORT) 常驻，共享租约，缺哪色补哪色"

if [ "$APPLY" != "1" ]; then
  if [ -n "$UPGRADE_TO" ]; then
    say "== 计划（--upgrade 干跑）=="
    say "把 blue/green 两色逐色换成镜像 $UPGRADE_TO：先换 standby（无流量）→ leader 退场让新 standby 接管 → 旧 leader 槽位换新镜像当 standby"
  else
    say "（干跑，没动任何东西）确认后加 --apply 执行"
  fi
  exit 0
fi

if [ -n "$UPGRADE_TO" ]; then
  upgrade_ha "$UPGRADE_TO"
  exit 0
fi

if ! running "$BASE-blue" && ! running "$BASE-green"; then
  say "两色都没在跑：先起 blue 当 leader，再起 green 当 standby"
  start_slot blue "$BLUE_PORT" "$GREEN_PORT"
  if ! wait_mode "$BLUE_PORT" leader "$READY_TIMEOUT"; then
    docker logs --tail 30 "$BASE-blue" 2>&1 || true
    die "blue 没在 ${READY_TIMEOUT}s 内成为 leader"
  fi
  start_slot green "$GREEN_PORT" "$BLUE_PORT"
  if ! wait_mode "$GREEN_PORT" standby "$READY_TIMEOUT"; then
    docker logs --tail 30 "$BASE-green" 2>&1 || true
    die "green 没在 ${READY_TIMEOUT}s 内进入 standby"
  fi
else
  for pair in "blue $BLUE_PORT $GREEN_PORT" "green $GREEN_PORT $BLUE_PORT"; do
    set -- $pair
    color=$1; port=$2; peer=$3
    if ! running "$BASE-$color"; then
      say "补起 $BASE-$color（:$port）"
      start_slot "$color" "$port" "$peer"
      if ! wait_mode "$port" standby "$READY_TIMEOUT" && ! wait_mode "$port" leader 5; then
        docker logs --tail 30 "$BASE-$color" 2>&1 || true
        die "$BASE-$color 没在 ${READY_TIMEOUT}s 内进入 standby/leader"
      fi
      say "  $BASE-$color 已上线（mode=$(mode_of "$port")）"
    fi
  done
fi

say ""
say "== 结果 =="
OK=1
for pair in "blue $BLUE_PORT" "green $GREEN_PORT"; do
  set -- $pair
  color=$1; port=$2
  h=$(code "http://127.0.0.1:$port/healthz")
  m=$(mode_of "$port")
  say "  $BASE-$color（:$port）→ $h，mode=${m:-?}"
  [ "$h" = "200" ] || OK=0
done
[ "$OK" = "1" ] || die "有槽位不健康，见上面输出"
say "完成。两色常驻：一个 leader 处理写与 Caddy 下发，一个 standby 只读待命"
