#!/usr/bin/env bash
# 一键发版：升版本 → 写 CHANGELOG → 提交 → 打 tag → push →（可选）构建镜像并滚动升级
# 用法：
#   tools/release.sh 0.29.5 --notes-file /tmp/notes.md [--build] [--push-hub] [--no-push] [--dry] [--force]
# 说明：
#   --notes-file  Release/CHANGELOG 的正文（markdown 列表），必填；脚本把它插到 CHANGELOG 顶部
#   --build       额外构建镜像、打 tag、跑 tools/rolling-upgrade.sh --apply，并校验 /healthz
#   --push-hub    构建完把镜像推到 Docker Hub（jianghugs/cf-tunnel-panel，$VERSION + latest）；需先 docker login
#   --no-push     只本地提交与打 tag，不 push（想先复核时用）
#   --dry         只打印将要做什么，不写任何文件
#   --force       允许工作区不干净 / 版本号没变
set -euo pipefail

VERSION=""; NOTES=""; DO_BUILD=0; NO_PUSH=0; DRY=0; FORCE=0; PUSH_HUB=0
PANEL_PORT="${PANEL_PORT:-8090}"

while [ $# -gt 0 ]; do
  case "$1" in
    0.*|[0-9]*) VERSION="$1"; shift ;;
    --notes-file) NOTES="${2:-}"; shift 2 ;;
    --build) DO_BUILD=1; shift ;;
    --push-hub) PUSH_HUB=1; shift ;;
    --no-push) NO_PUSH=1; shift ;;
    --dry) DRY=1; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) sed -n '2,/^set -euo/p' "$0"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

die() { echo "错误：$*" >&2; exit 1; }
step() { echo; echo "== $* =="; }

[ -n "$VERSION" ] || die "缺少版本号，例如：tools/release.sh 0.29.5 --notes-file /tmp/notes.md"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "版本号格式应为 X.Y.Z 或 X.Y.Z-rc.1，收到：$VERSION"
[ -n "$NOTES" ] || die "缺少 --notes-file（Release 说明）。先把这版改了什么写成 markdown 列表存文件里。"
[ -f "$NOTES" ] || die "notes 文件不存在：$NOTES"
[ -s "$NOTES" ] || die "notes 文件是空的：$NOTES"

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

# 宿主机没 node 时统一走 tools/node.sh（有 node 用本机的，没有就丢给容器；见 tools/node.sh 顶部说明）
if ! command -v node >/dev/null 2>&1; then
  node() { CFP_NODE_IN_CONTAINER=1 "$ROOT/tools/node.sh" "$@"; }
fi
step "检查环境（$ROOT）"
git rev-parse --git-dir >/dev/null 2>&1 || die "当前目录不是 git 仓库"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[ "$BRANCH" = "main" ] || echo "⚠️  当前分支是 $BRANCH（通常应在 main）"
if [ -n "$(git status --porcelain)" ] && [ "$FORCE" -ne 1 ]; then
  git status --short
  die "工作区有未提交改动。先提交，或加 --force"
fi
# 属主检查：面板容器以 1000:1000 跑，源文件被 root 改写过（宿主机直接跑脚本/补丁）时，
# 容器里再写就是 EACCES，而且静态资源是直接读盘不构建，问题会一路带到线上。
BADOWN="$(find src test tools docs -type f ! -user 1000 2>/dev/null | head -5)"
if [ -n "$BADOWN" ] && [ "$FORCE" -ne 1 ]; then
  echo "$BADOWN"
  die "上面这些源文件属主不是 1000:1000 → 先跑：chown -R 1000:1000 src test tools docs"
fi
git rev-parse -q --verify "refs/tags/v$VERSION" >/dev/null && die "tag v$VERSION 已存在"
CUR="$(node -p "require('./package.json').version")"
echo "当前版本：$CUR → 目标版本：$VERSION"

step "计划"
cat <<EOF
  1. package.json          : $CUR → $VERSION
  2. CHANGELOG.md          : 顶部插入 "## v$VERSION" 段（内容取自 $NOTES）
  3. git commit            : "release: v$VERSION"
  4. git tag               : v$VERSION
  5. git push              : origin ${BRANCH}$([ "$NO_PUSH" -eq 1 ] && echo "（已跳过）")
$([ "$DO_BUILD" -eq 1 ] && echo "  6. 构建镜像 + 滚动升级 + 校验 /healthz（端口 $PANEL_PORT）" || echo "  6. 跳过镜像构建（要构建加 --build）")
$([ "$PUSH_HUB" -eq 1 ] && echo "  7. 推送 Docker Hub  : ${HUB_REPO:-jianghugs/cf-tunnel-panel}:$VERSION 与 :latest" || true)
EOF
if [ "$DRY" -eq 1 ]; then echo; echo "（--dry 到此为止，没有写入任何文件）"; exit 0; fi

step "1/6 写 package.json"
node -e '
const fs=require("fs"),f="package.json";
const p=JSON.parse(fs.readFileSync(f,"utf8"));
p.version=process.argv[1];
fs.writeFileSync(f, JSON.stringify(p,null,2)+"\n");
' "$VERSION"

step "2/6 写 CHANGELOG.md"
python3 - "$VERSION" "$NOTES" <<'PY'
import sys, pathlib
ver, notes_file = sys.argv[1], sys.argv[2]
p = pathlib.Path('CHANGELOG.md')
text = p.read_text(encoding='utf-8')
if f'## v{ver}' in text:
    sys.exit(f'CHANGELOG 里已经有 v{ver} 段')
body = pathlib.Path(notes_file).read_text(encoding='utf-8').strip()
section = f'## v{ver}\n\n{body}\n\n'
# 插到第一个 "## " 之前；没有就追加
idx = text.find('\n## ')
if idx == -1:
    new = text.rstrip() + '\n\n' + section
else:
    new = text[:idx+1] + section + text[idx+1:]
p.write_text(new, encoding='utf-8')
print(f'CHANGELOG 已插入 v{ver}（{len(body.splitlines())} 行）')
PY

step "3/6 提交"
# 把工作区里所有改动一起提交：以前只 add package.json + CHANGELOG，
# 用 --force 跳过了「工作区脏」检查时，代码改动会被悄悄留在工作区 ——
# 后果是「tag 指的提交里没有发布出去的代码」，镜像与源码对不上（v0.29.11 就这么翻过车）。
git add -A
if git diff --cached --quiet; then
  echo "没有可提交的改动（版本号与 CHANGELOG 也没变？）" >&2
  [ "$FORCE" -eq 1 ] || exit 3
fi
git commit -q -m "release: v$VERSION" || true
git --no-pager log --oneline -1

step "4/6 打 tag"
git tag -a "v$VERSION" -m "v$VERSION"
echo "已创建 tag v$VERSION"

if [ "$NO_PUSH" -eq 1 ]; then
  step "5/6 跳过 push（--no-push）"
else
  step "5/6 push"
  # GitHub 的 SSH 时而抽风（Connection reset / closed），重试几次比让人手工补推更省事
  push_retry() {
    local ref="$1" i
    for i in 1 2 3 4 5 6; do
      # 以 git push 的退出码为准：连 ls-remote 判活会在 SSH 抖动时误报失败（实际已推成）
      if git push origin "$ref"; then return 0; fi
      echo "  push 第 $i 次没成功，8 秒后重试…"
      sleep 8
    done
    return 1
  }
  push_retry "$BRANCH" || die "push 分支失败（网络问题？先 git push origin $BRANCH 再重跑本脚本）"
  push_retry "v$VERSION" || die "push tag 失败（网络问题？先 git push origin v$VERSION 再重跑本脚本）"
  echo "已 push $BRANCH 与 tag v$VERSION —— release workflow 会自动建 Release 并推 ghcr 镜像"
fi

if [ "$DO_BUILD" -eq 1 ]; then
  step "6/6 构建镜像 + 滚动升级"
  # 发版后要同时验「本机」和「公网」两跳：公网那条经 Cloudflare → cloudflared → Caddy，
  # 曾经出现过本地 200、公网 502（两个 Caddy 抢 8080）的事故 —— 不验公网等于没发。
  PANEL_HOST="${PANEL_HOST:-panel.jianghugs.shop}"
  node tools/codehash.js
  docker compose build panel --build-arg "GIT_SHA=$(git rev-parse --short HEAD)"
  docker tag cf-tunnel-panel:local "cf-tunnel-panel:$VERSION"
  IMG_HASH="$(docker run --rm --entrypoint cat cf-tunnel-panel:local /app/.code-hash)"
  echo "镜像内 code-hash：$IMG_HASH"
  # 第二道锁：镜像里不许混进监控运行数据（grafana.db 里有 admin 口令 hash）。
  # .dockerignore 是第一道；这里构建完立刻验，漏了就别升级、别推 Docker Hub。
  bash tools/check-image.sh "cf-tunnel-panel:$VERSION" || die "镜像内容校验失败（见上）"
  if docker inspect -f '{{.State.Running}}' cf-tunnel-panel-blue 2>/dev/null | grep -q true && docker inspect -f '{{.State.Running}}' cf-tunnel-panel-green 2>/dev/null | grep -q true; then
    echo "检测到 HA 常驻（blue+green 都在跑）→ 逐色换镜像"
    PANEL_HOST="$PANEL_HOST" MOUNT_SRC=0 bash tools/ha-up.sh --apply --upgrade "cf-tunnel-panel:$VERSION"
  else
    PANEL_HOST="$PANEL_HOST" MOUNT_SRC=0 bash tools/rolling-upgrade.sh --apply
  fi
  echo
  echo "--- /healthz ---"
  # 滚动升级会把 leader 换到另一色，端口可能是 8090 也可能是 8095 → 两个都探，取有响应的那个
  LIVE=""; RESP=""
  for cand in "$PANEL_PORT" 8090 8095; do
    out="$(curl -fsS --max-time 4 "http://127.0.0.1:$cand/healthz" 2>/dev/null)" || continue
    [ -n "$out" ] || continue
    # HA 常驻下 standby 也回 200，只认 mode==leader 的那个端口
    if printf '%s' "$out" | grep -q '"mode":"leader"'; then
      LIVE="$cand"; RESP="$out"; break
    fi
  done
  [ -n "$LIVE" ] || die "滚动升级后没有任何实例在 /healthz 上响应（8080/8090/8095 都试过了）"
  printf '%s' "$RESP" | VERSION="$VERSION" LIVE="$LIVE" python3 -c '
import json, os, sys
d = json.load(sys.stdin)
print("端口", os.environ["LIVE"], {k: d.get(k) for k in ("version", "mode", "code", "imageCode", "drift")})
ver, want = d.get("version"), os.environ["VERSION"]
if ver != want:
    sys.exit("版本号不符：期望 %s，实际 %s" % (want, ver))
if d.get("mode") != "leader":
    sys.exit("没有实例处于 leader（mode=%s）" % d.get("mode"))
if d.get("drift") is not False:
    sys.exit("drift 为 true：镜像内代码与运行代码不一致")
' || die "部署校验失败（见上一行原因）"
  echo "✅ 部署校验通过"

  # 再验一次公网：本机 curl 通不代表外网通。
  PUBLIC_BASE="${PANEL_PUBLIC:-https://$PANEL_HOST}"
  if [ -n "$PANEL_HOST" ]; then
    PCODE="000"
    for _ in 1 2 3; do
      PCODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$PUBLIC_BASE/healthz" 2>/dev/null || echo 000)
      [ "$PCODE" = "200" ] && break
      sleep 2
    done
    echo "  公网 $PUBLIC_BASE/healthz → $PCODE"
    [ "$PCODE" = "200" ] || die "公网不通（$PCODE）：查 cloudflared 是否在线、8080 上是不是只有生产 Caddy"
    echo "✅ 公网校验通过"
  fi

  # 预热边缘缓存：发版后 URL 里的 ?v= 都变了，边缘那边还是上一版的 app.css / app.js。
  # 不管的话：第一个访客要等回源（慢一点），概览页还会弹一条「面板换过版本，点立即预热」。
  # 这里把面板自己的资源清单先抓一遍（18 个路径，3~5 秒），提示就不会再出现。
  # 抓的是公网 URL，静态资源与 /login 都免登录，所以不需要任何凭据。
  # 失败只警告、不阻断：大不了回到「手动点一次」。
  if [ "$DO_BUILD" -eq 1 ] && [ -n "${PANEL_HOST:-}" ] && [ "${PCODE:-000}" = "200" ]; then
    step "预热边缘缓存（$PUBLIC_BASE）"
    WARMPATHS="$(bash tools/node.sh -e 'process.stdout.write(require("./src/core/web").warmPaths().join("\n"))' 2>/dev/null || true)"
    if [ -n "$WARMPATHS" ]; then
      WOK=0; WTOT=0
      while IFS= read -r _wp; do
        [ -n "$_wp" ] || continue
        WTOT=$((WTOT + 1))
        _wc=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$PUBLIC_BASE$_wp" 2>/dev/null || echo 000)
        case "$_wc" in 2*|3*) WOK=$((WOK + 1)) ;; esac
      done <<< "$WARMPATHS"
      if [ "$WOK" -ge $((WTOT * 3 / 4)) ]; then
        echo "✅ 边缘缓存已预热（$WOK/$WTOT 个路径）"
      else
        echo "⚠️  预热只成功 $WOK/$WTOT —— 发版照常，概览页会显示提示，可手动点「立即预热」"
      fi
    else
      echo "  跳过预热（拿不到资源清单，可能 node 跑不起来）"
    fi
  fi

  # 推到 Docker Hub：放在「本机 + 公网都验过」之后 —— 发布出去的镜像必须是已经跑起来过的那份。
  # 认证靠本机已有的 /root/.docker/config.json（docker login 一次即可），脚本不再收 token。
  if [ "$PUSH_HUB" -eq 1 ]; then
    HUB_REPO="${HUB_REPO:-jianghugs/cf-tunnel-panel}"
    step "推送 Docker Hub（$HUB_REPO）"
    if [ ! -s "$HOME/.docker/config.json" ]; then
      die "本机没有 docker 登录凭据，先执行：docker login -u jianghugs"
    fi
    docker tag "cf-tunnel-panel:$VERSION" "$HUB_REPO:$VERSION"
    docker tag "cf-tunnel-panel:$VERSION" "$HUB_REPO:latest"
    docker push "$HUB_REPO:$VERSION"
    docker push "$HUB_REPO:latest"
    echo "✅ 已推送 https://hub.docker.com/r/$HUB_REPO （$VERSION + latest，单架构 amd64）"
  fi
fi

  # 旧镜像回收：面板镜像每版约 460MB，只留最近 2 个 tag。
  # 只在 --build 时才有新镜像产生，不带 --build 的发布不该动本机镜像。
  # 回收范围要同时覆盖两个仓库：本地构建的 cf-tunnel-panel:<ver>
  # 与 --push-hub 打出来的 jianghugs/cf-tunnel-panel:<ver>（漏掉后者会白占 1.4GB）。
  # :local 是 HA 起容器用的别名、:latest 是 Docker Hub 的浮动 tag，都不动。
  if [ "$DO_BUILD" -eq 1 ] && command -v docker >/dev/null 2>&1; then
    OLDIMG=$(docker images --format '{{.Repository}}:{{.Tag}} {{.CreatedAt}}' \
      | grep -E '^(cf-tunnel-panel|jianghugs/cf-tunnel-panel):' \
      | grep -vE ':(local|latest) ' \
      | sort -k2 -r | tail -n +3 | cut -d' ' -f1)
    if [ -n "$OLDIMG" ]; then
      echo "$OLDIMG" | xargs -r docker rmi >/dev/null 2>&1 || true
      echo "已回收旧镜像：$(echo "$OLDIMG" | tr '\n' ' ')"
    fi
    # 顺手清掉 build / 覆盖 tag 留下的 <none> 悬空镜像（只删无 tag 的，不动任何命名镜像）
    docker image prune -f >/dev/null 2>&1 || true
  fi

step "完成"
cat <<EOF
接下来可以核对：
  Release : https://github.com/jianghugs/cf-tunnel-panel/releases/tag/v$VERSION
  CI      : curl -sL "https://api.github.com/repos/jianghugs/cf-tunnel-panel/actions/runs?per_page=1" | grep -E '"conclusion"|"name"'
  镜像    : docker pull ghcr.io/jianghugs/cf-tunnel-panel:$VERSION$([ "$PUSH_HUB" -eq 1 ] && echo "
            docker pull ${HUB_REPO:-jianghugs/cf-tunnel-panel}:$VERSION")
EOF
