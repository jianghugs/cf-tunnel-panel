# 给接手这个项目的 AI 的说明（AGENTS.md）

> 这是 **cf-tunnel-panel** 的交接入口。先读完本文件，再动代码。
> 人类维护者：jianghugs。仓库：https://github.com/jianghugs/cf-tunnel-panel

## 1. 项目是什么

Cloudflare 隧道 + Caddy 的可视化面板：用一条（或多条）Cloudflare Named Tunnel 把本机服务暴露到公网，
面板负责「隧道出口管理 + 域名/路径分流规则 + 鉴权/限流/维护页 + 审计 + 指标 + 监控 + 一键体检」。

线上实例：https://panel.jianghugs.shop （Grafana 走 https://grafana.jianghugs.shop ）
技术栈：纯 Node.js（无框架、无 ORM、无构建步骤）+ 原生前端（`src/web/pages/*.html` + `src/web/assets/*.js`）+ Caddy admin API + cloudflared 子进程。

## 2. 运行环境（重要）

- 服务器：`root@61.128.209.254 -p 13232`（主机名 `xzx-docker-59`，Ubuntu 24.04，x86_64）
- 项目目录：`/opt/cf-tunnel-panel`（`data/` 里有全部密钥：面板口令哈希、TOTP 种子、CF API token、隧道 token）
- 配置快照仓库：`/opt/cf-tunnel-panel-config`（root crontab 每 15 分钟 `tools/git-snapshot.sh`）
- 端口：面板 blue `:8090` / green `:8095`（同一时刻只有一个 leader），Caddy `127.0.0.1:8080`（admin `127.0.0.1:20190`），
  Grafana `:3000`、Prometheus `:9090`、Alertmanager `:9093`，演示上游 t-site `:8088`、t-adminer `:8082`、t-ttyd `:7682`、mariadb `:3307`
- 注意：`192.168.0.59:8080` 被别的服务占用，所以 **Caddy 只监听 127.0.0.1:8080**（`state.settings.caddyListen`），
  隧道 ingress 指向 `http://127.0.0.1:8080`。

## 3. 起来 / 停下来

```bash
cd /opt/cf-tunnel-panel
docker compose up -d caddy demo                      # Caddy + 演示上游 whoami
docker compose --profile bootstrap up -d panel       # 首次起蓝色槽位
docker compose -f tools/monitoring/docker-compose.yml up -d
docker compose -f tools/test-stack.yml up -d         # 演示服务：nginx/mariadb/adminer/ttyd
```

## 4. 发布（唯一正确姿势）

```bash
cd /opt/cf-tunnel-panel
bash tools/release.sh <ver> --notes-file /tmp/notes-<ver>.md --build --force
```

它会：改 `package.json` → 往 `CHANGELOG.md` 插该版本段（**不要手写，否则脚本会拒绝**）→ `git add -A` 提交 →
打 tag → push（带 6 次重试）→ `--build` 构建镜像 → 滚动升级（blue↔green）→ 断言 `/healthz`。

镜像会同时推到 **ghcr.io**（CI 构建，amd64+arm64）与 **Docker Hub `jianghugs/cf-tunnel-panel`**
（CI 侧靠 secret `DOCKERHUB_TOKEN`，没配就只推 ghcr 并留一条 warning；本机侧用 `--push-hub` 补推，
单架构）。`--push-hub` 在「本机 + 公网都验过」之后才推，发布出去的镜像一定是跑起来过的那份。

发布后等 1–2 分钟再查 Release 与 ghcr / Docker Hub 短 tag（workflow 有延迟）：

```bash
curl -s https://api.github.com/repos/jianghugs/cf-tunnel-panel/releases/latest | grep tag_name
curl -s "https://hub.docker.com/v2/repositories/jianghugs/cf-tunnel-panel/tags?page_size=5" | head -c 400
curl -s https://panel.jianghugs.shop/healthz      # version / mode / code / imageCode / drift
```

`drift:false` 且 `code == imageCode` 才算干净：`code` 是运行中代码的指纹，`imageCode` 是镜像指纹。

## 5. 改代码时的三条路

| 场景 | 做法 | drift |
|---|---|---|
| 线上热修（快） | `docker cp src/… <leader>:/app/src/…` + `docker restart <leader>` | 变 true |
| 正式发布 | `tools/release.sh … --build`（推荐） | false |
| 本地开发 | `MOUNT_SRC=1` 挂工作区进容器 | true |

**容器真正入口是 `/app/src/server.js`**（`package.json` 的 `main`）—— cp 到 `/app/server.js` 完全无效。
部署前先确认哪一色是 leader：

```bash
for p in 8090 8095; do curl -s -m 3 http://127.0.0.1:$p/healthz | grep -q '"mode":"leader"' && echo "leader=$p"; done
```

## 6. 不变量（破坏它们会出线上事故）

1. `state.json` / Caddy 配置下发 / cloudflared 进程 **只能有一个属主**：第二实例是只读 standby，写请求返回 409 `STANDBY`。
2. 跨实例共享的东西一律以 `DATA_DIR` 磁盘为事实源（sessions、state mtime 重载、history、selfcheck 留痕）。
3. 槽位上游用 `round_robin` + 主动健康检查，**不要 `first`**（实测会反复重试死上游、切主窗口 3–5s）。
4. 健康检查只在对端真的在线时下发（对端不在监听就只写自己），否则日志被 `connection refused` 刷爆。
5. 规则里 `path:'/'` 的条会吃掉同域名其余路径 → 有 `src/core/guard.js` 遮蔽检测，`POST /api/routes?force` 才能放行。
6. 一条 Named Tunnel **只给一台机器用**：多连接器会让 Cloudflare 随机分流（曾导致 1/3 请求落到别的机器的 frp 上）。
   同一个面板的 HA 双实例同理：备份实例（standby）**默认不再拉 cloudflared**（v0.29.85 起），`/api/cf/tunnels` 里每条隧道应只有 4 条连接、机器上只有 2 个 cloudflared 进程。
   代价是老实例退场到新实例接管之间 CF 侧有 1~6 秒没有 connector（530）。要「升级窗口零中断」就把备份实例用 `-e PANEL_HA_WARM=1` 起来，升级完再正常重启回严格模式。
7. `state.json` 不存在时拒绝首次 push（`PANEL_ALLOW_FRESH_PUSH=1` 才放）。
8. 审计只统计 mutating；测试请求必须带 `x-cfp-test: 1`，否则会把「变更趋势」刷成上万的假数字。
9. 长模板函数（`src/core/web.js` 的 `loginPage()` / `pageShell()`）**整函数替换**，不要锚点局部拼接（曾把文件切坏 500）。
10. 渲染函数里 `const` 别写在 `try` 块内再在块外引用（曾 `ReferenceError: r is not defined` 整块 UI 白）。

## 7. 测试（三套）

```bash
# API（会先快照你当前的规则/设置，跑完还原；务必带 x-cfp-test）
PANEL_URL=http://127.0.0.1:8090 PANEL_PASS=<面板口令> node test/api.test.mjs

# 前端（jsdom，需要 puppeteer 之外的东西？不需要，但要有 jsdom）
NODE_PATH=/tmp/jsd/node_modules node test/dom.test.cjs

# 真 Caddy 端到端（会写真生产配置！先读下面「第三套的真相」）
node test/e2e-caddy.mjs
```

**宿主机没有 node 时用 docker 跑**（本机即如此：`node`/`npm`/`caddy` 都没有，`/tmp/jsd` 里的依赖也会丢）：

```bash
# 依赖装一次（bcryptjs/qrcode 是运行时依赖，缺了 API 测试会挂 5 条 MODULE_NOT_FOUND）
docker run --rm -v /tmp/jsd:/j -w /j node:22-alpine sh -c 'echo "{\"name\":\"jsd\",\"private\":true}" > package.json && npm i bcryptjs qrcode jsdom@31'

# API：--network host 必须（测试要连 127.0.0.1:8090）
docker run --rm --network host -v "$PWD":/w -v /tmp/jsd:/j -w /w \
  -e NODE_PATH=/j/node_modules -e PANEL_URL=http://127.0.0.1:8090 -e PANEL_PASS='<面板口令>' \
  node:22-alpine node test/api.test.mjs

# DOM：同样要 --network host；漏掉 PANEL_PASS 会停在登录页，harness 空指针直接崩
docker run --rm --network host -v "$PWD":/w -v /tmp/jsd:/j -w /w \
  -e NODE_PATH=/j/node_modules -e PANEL_PASS='<面板口令>' \
  node:22-alpine node test/dom.test.cjs
```

基线（2026-12-03，v0.29.128）：生产 API 481/481、体检 16 项、DOM 258/258、e2e 39/39、纯函数单测（`bash tools/unit.sh`：guard/hitstats/certwatch/auth，几秒跑完）。在临时实例上跑（其 CADDY_ADMIN 指向死端口）时 API 会是 469/469 + 跳过 12 条（经真实 Caddy 的用例 + 依赖面板槽位端口的护栏用例），注意临时 data 目录要先 `cp -a data` 并删掉 `.leader.json`，否则会读到生产的租约变成 standby。⚠️ 预热接口 `POST /api/cf/cache/warm` 没有 Host 头可用时会回落到 `https://127.0.0.1:端口`，那是**回环**、不是公网入口：回环预热只记代码指纹、不覆盖 `state.warm.host`（v0.29.97 起），否则下次发版 leader 自愈预热就会去抓那个回环地址、18 条全失败、概览页冒红条。⚠️ 回环预热（不带 Host，回落到 `https://127.0.0.1:端口`）**只写一个 `loopbackAt` 时间戳，不碰 `code/ok/badCount/hit/paths`**（v0.29.122 起）—— 2026-12-03 踩过：这些字段被整体覆盖成「当前版本 + 18 个全失败」后，概览页红条常驻、自愈预热又因为 `code === 当前版本` 直接 return，红条永久不消。手动修的时候要显式带 `{"host":"panel.jianghugs.shop"}`，并且只打**当前 leader** 的端口（standby 一律 409）。

#### 📨 通知通道的血缘（v0.29.100）
- **`/api/settings` 的通道必须写在 `body.notify.channels` 里**：放到顶层会被静默忽略、依然回 `{"ok":true}`（排查时白试了两次）；响应里的 `channel.secret` 恒为空串（`publicSettings()` 脱敏），要验真值只能读 `data/state.json`。

通道统一存 `state.settings.notify.channels[]`，每条 `{id, name, format, url, secret, chatId, enabled}`：

- `generic / dingtalk / feishu / bark` 都靠 **url** 成立；`telegram` **没有 url**，靠 `secret`（Bot Token）+ `chatId` 成立 —— 所以 `channelList()` 的过滤条件不能只看 url，否则 Telegram 通道会被静默丢掉（改的是 `src/core/notify.js` 里那条 `.filter`）。
- Telegram 的错误**不全是** HTTP 非 2xx：有些情况回 `200 + {"ok":false}`，`sendOne()` 里会解析 body 判 `ok===false` 再抛错，否则会被记成「发送成功」。
- 正文字段一律**不启用 `parse_mode`**：通知里有主机名/URL，按 HTML 解析时一个 `<` 或 `&` 就 400。
- 生产这台机器直连 `api.telegram.org`（解析到 IPv6），不需要代理，单条约 1.2~1.4 秒（TLS 握手占 0.9s）。
- 注意：`test/api.test.mjs` 的 Telegram 用例结尾会 `POST /api/settings {channels: []}` 清空通道 —— **跑完生产全量 API 回归后，生产上配好的通道会没掉，要重配一次**。

#### 🧹 用容器跑工具、又直接挂在 data/ 上时（v0.29.104）

`docker run -v "$PWD/data:/data" node:22-alpine node tools/xxx.js` 是以 **root** 跑的，写出来的文件属主变成 `root:root`，而面板进程是 `uid=1000` —— 之后它 append 审计日志会 EACCES，但**日志里不报错、界面上只是"新的审计记录不见了"**，很难想得到是属主问题。所以：

- 任何会写 `data/` 的一次性工具跑完，**立刻** `chown -R 1000:1000 data/<被写的目录>`，并顺手 `tail` 一下目标文件确认面板还能往里写。
- 判断有没有踩到：`curl -u … /api/logs?limit=200` 里搜 `EACCES`/`EPERM`；或者做一次写操作再看审计里有没有那条。
- `/api/audit` 一次请求会读「今天+昨天」两遍以上（list/stats/actions 各一份），所以审计文件被探针行灌大时它会明显变慢 —— `tools/prune-audit.js` 专清这种噪音（默认只预览，`--apply` 才删且先备份到 `data/backups/audit-prune-*`）。

#### 📏 覆盖率的口径

`npm run coverage`（`tools/coverage.sh`，c8）只统计 **4 个纯函数模块**：guard 79% / hitstats 91% / certwatch 33% / auth 31%。
别拿它当「项目覆盖率」——c8 只看得见当前进程里被 require 过的代码，而路由层、HTTP 层、前端是由 api/dom/e2e 三套跑在**独立进程与真浏览器**里测的，c8 数不到。要把它们算进去只能上 nyc 的跨进程埋点，收益不抵成本，所以这里只报这 4 个模块的真实数字。

⚠️ `POST /api/routes` 是**整表替换**，而且**没有 dryRun**（传了也照写）。别拿它「先干跑看看行不行」：2026-12-01 就因为带 `{"dryRun":true,"routes":[一条]}` 试探，把线上 8 条规则覆盖成了 1 条，靠 `data/backups/*-routes.json` 里几分钟前那份快照才恢复（恢复后必须逐条核对 host/path/upstream，再打公网验证 panel/demo/grafana）。要判断一条规则能不能加，只能先备份 `data/state.json`、在临时实例上试，或看真实写入响应里的 `warnings` 后决定是否保留。

📊 监控口径（2026-12-02 起）：Prometheus **只抓 8090/8095 两色实例本身**，别再抓 8080 —— 8080 是 Caddy 指向「当前 leader」的入口，与正在跑的那一色是同一个进程，抓两份会让 up / 请求数 / 5xx 全部翻倍。`alerts.yml`（`tools/monitoring/prometheus/` 与 `docs/` 两份副本，必须逐字节一致）里凡是「实例健康」类规则都带 `... and on(instance) cf_role{role="leader"} == 1`：备用实例不持 cloudflared、也从不推 Caddy，不按 role 过滤就会常年挂着几条假 firing（2026-12-02 之前就挂着 4 条）。改完要 `docker restart cfp-prometheus` 让它在挂载目录里重新载入。

另有两条不依赖面板的静态自检：`npm run test:i18n`（字典重复键/空译文）与 `npm run test:openapi`（代码里的 /api 路由必须都在 docs/openapi.json 里，改了接口记得 `node tools/openapi.js --gen`）。

**第三套 `e2e-caddy.mjs` 的真相**（原来这里写「起临时 Caddy :8180 / admin :20290，不碰生产」，是错的）：脚本里没有任何 `spawn caddy`，它用 basic auth 直连本机 leader 面板，`POST /api/routes` 把 6 条探针规则（`e2e-strip` / `e2e-keep` / `e2e-auth` / `e2e-hostA` / `e2e-hostB` / `e2e-ws`，upstream 指向脚本自起的本地 HTTP+WS 服务）**塞进线上规则表**，由面板推给线上 Caddy（127.0.0.1:20190）；同时临时打开「维护模式」、把 `127.0.0.1/32` 拉进 IP 黑名单。快照落在 `/tmp/e2e-routes-<pid>.json`，`finally` 里还原。**跑完要自己复核一遍**：规则条数与跑前一致、`maintenance.on=false`、`ipDeny` 为空。

三个必踩的坑：

- `CADDY_PORT` 必须等于**线上 Caddy 的监听口 8080**（不是随便挑个空闲口）；
- `E2E_STANDBY_PORT` 默认 8096 常被别的进程占用，换一个（如 8196）；
- 第二实例要读到 leader 的租约：容器里跑必须把真 `data` 挂进 `/data`（脚本从 `/api/system` 取到的 `dataDir` 是**容器内路径** `/data`），否则第二实例用空目录起、直接自己当 leader，standby 那几条断言全挂。

```bash
docker run --rm --network host -v "$PWD":/w -v "$PWD/data":/data -v /tmp/jsd:/j -w /w \
  -e NODE_PATH=/j/node_modules -e PANEL_URL=http://127.0.0.1:8090 -e PANEL_PASS='<面板口令>' \
  -e CADDY_PORT=8080 -e E2E_STANDBY_PORT=8196 \
  node:22-alpine node test/e2e-caddy.mjs
```

### 本地"真 Caddy"端到端（不碰生产）

`test/api.test.mjs` 里有 13 条要「经真 Caddy 取证」的用例（分享链接、维护模式 503、IP 黑名单 403、护栏、WS 升级）。没有边缘时它们被 SKIP；想真跑：

```bash
./tools/caddy-test.sh start            # 一次性 Caddy：admin 127.0.0.1:20299，边缘 :8089
PANEL_PASS=... ./tools/local-e2e.sh    # 一次性面板(:8182，data 是副本) → 推配置 → 跑 api 套件
./tools/caddy-test.sh stop             # 收尾
```

`local-e2e.sh` 会把副本里的 `caddyListen` 改成 `:8089`、上游 `127.0.0.1:8090/8095` 改指 `8182`、清空黑名单与维护模式 —— 只碰临时容器，生产 Caddy 与生产面板都不受影响。加 `--e2e` 顺带跑 `test/e2e-caddy.mjs`（`CADDY_PORT=8089`）。

### 静态检查 / 全量验证

```bash
./tools/check.sh     # = npm run check：requires → i18n → openapi → alerts → lint（宿主机没 npm 也能跑）
npm run verify       # 再加 smoke + local-e2e（有 npm 的机器或 CI）
```

已知假失败模式：改完代码刚重启时，固定 `sleep` 等待会抖 → 用 `waitFor(fn, 8000)`（`test/dom.test.cjs` 里已有）。
`jsdom` 的 `localStorage` 每次 `open()` 都是新的，别指望跨「刷新」保留状态。

同一实例上先跑过 `api.test.mjs` 再跑 `dom.test.cjs` 会互相污染：API 套件收尾的「还原规则」在临时实例上常失败（`HTTP 400`），只留下一两条没有 host 的测试规则，于是 DOM 里 `规则页: 主机名用徽标显示` 会假失败（规则存在、`.rule [data-k="host"]` 也在，但 host 为空自然没有 `.badge-host`）。跑 DOM 前先重新 `cp -a data` 拿一份干净数据。

验「未命中 → 404」别用 fetch 直打 `127.0.0.1:8080`：本部署有一条 `host=127.0.0.1 path=/` 的兜底规则（带 basicAuth），任何路径都会被它接住变成 401。要换一个没有任何规则匹配的 Host（`e2e-caddy.mjs` 已改成 `rawGet(path, 'e2e-no-rule.example.test')`）。

### 跑 node：一律用 tools/node.sh

本机是 Alpine 宿主、没装 node。所有要 node 的命令都走仓库里的跑器：

```bash
tools/node.sh -p 'process.version'   # 有本机 node 就用，没有就丢给 node:22-alpine 容器
tools/node.sh tools/codehash.js
```

`tools/release.sh` 已经自己接上了，发版照旧 `bash tools/release.sh <版本> --notes-file /tmp/notes.md --build --force`，
不要再手工 `PATH=/tmp/nodebin:$PATH`。

## 8. 排障速查

| 现象 | 先看什么 |
|---|---|
| 页面样式全丢 / 404 页面来自别的服务 | `curl -sI https://panel.jianghugs.shop/login` 看有没有 `via: 1.1 Caddy`；再看 `GET /accounts/<acc>/cfd_tunnel/<tid>/connections` 有没有多余连接器 |
| 502 / 530 | **先 `ss -ltnp \| grep 8080` 确认只有一个 caddy**（两个 = SO_REUSEPORT 抢端口，见下方小节）；再看 `docker logs cf-tunnel-caddy --tail 50`；`curl -s -u admin:<pass> http://127.0.0.1:8090/api/routes` 看上游端口 |
| 面板打不开但容器在 | `curl -s http://127.0.0.1:8090/healthz`；两色 leader 判断（见上） |
| 体检红项 | 面板「监控 → 一键体检」跑 14 项，每项带「怎么办」；或 `curl -s -u admin:<pass> 'http://127.0.0.1:8090/api/selfcheck?scope=quick'` |
| 隧道重连多 | 出口卡有 `重连 ×N` 徽标；体检 `出口链路稳定性` 项；必要时把协议从 `auto` 改 `http2` |

### 公网 502、本地却是 200

症状：`curl -sI https://panel.jianghugs.shop/healthz` 返回 502，但
`curl -s -H 'Host: panel.jianghugs.shop' http://127.0.0.1:8080/healthz` 是 200 —— 或者反过来，
连着打几次，200 和 502 交替出现。

先看谁在听 8080：

```bash
ss -ltnp | grep 8080
```

正常只有一条（`cf-tunnel-caddy` 容器里的 caddy，pid 形如 531480）。如果看到**两条 caddy**
抢同一个 `127.0.0.1:8080`，就是 SO_REUSEPORT：两个进程都在 accept，其中挂着旧配置的那个会把
`panel.jianghugs.shop` 指向已经停掉的旧颜色端口（例如滚动升级后 8090 已经没了），于是公网随机 502。

处理：把非生产那个 `docker rm -f` 掉（本地调试用的 `caddy-test`、预览实例自带的临时 Caddy 都算）。
**别在 8080 上起自己的测试 Caddy** —— 调试一律用 8089 / 20299 这类高位端口。

教训：这次是排查 pusher 竞态时起的 `caddy-test` 忘了收，导致 0.29.42 上线后公网随机 502，
排查了半天配置，实际是端口被抢。

## 9. 提交 / 协作约定

- 直接提交到 `main`，提交信息中文，形如 `feat(规则): …` / `fix(隧道): …` / `docs: …` / `release: v0.29.40`。
- 每次发版必须同步 `CHANGELOG.md`（脚本插）、`README.md` 与 `README.zh-CN.md`（各加一节 highlights）、`docs/ROADMAP.md`（加 ✅ 段）。
- 中英双语：面板自带 i18n（`src/core/i18n.js`），新增中文文案要同时给英文（英文页残留中文会被 `test/dom.test.cjs` 的覆盖率断言盯上）。

## 10. 想更深入了解

- `HANDOVER.md` —— 14 节完整交接文档（架构、目录地图、DATA_DIR 布局、发版六个坑、本机约束、第一组命令）
- `docs/CLOUDFLARE-TUNNEL.md` —— 怎么申请隧道、token 从哪来、1033/530 怎么解、多连接器事故复盘
- `docs/PROMETHEUS-GRAFANA.md` —— 监控栈与告警规则
- 面板「设置 → 怎么申请隧道」有同样的步骤卡片

## 📦 边缘缓存预热的口径

- 概览页那条「面板刚更新到 vX.Y.Z，点立即预热」的判据是 **`state.warm.code` != 当前代码指纹前 8 位**，不是「有没有抓过公网」。
- `tools/release.sh` 发版后会按 `warmPaths()` 抓一遍公网资源（边缘立刻暖，18 个路径），但**它不写 state** —— 所以提示仍然在。
- 真正把 `state.warm` 写进去的是面板自己：leader 接管 30 秒后若发现版本不一致，就按**上次成功预热过的域名**（`state.warm.host`）重跑一次。只在「上次 ok>0 且记着域名」时做，绝不猜域名（猜错会把 demo 域名当面板域名，18 个路径全 404 → 横幅变成红条）。
- 相关代码：`src/routes/cf.js` 的 `warmCache()`（路由与自愈共用）、`src/server.js` 的 `startLeaderWork()`、`src/core/web.js` 的 `warmPaths()`。
- `/boot.js` 只有 250 字节（主题 + 语言），翻译字典在 `/dict.js`（1014 条，仅英文页面加载，带 `?v=` 一年 immutable）。别再把字典塞回 boot.js。

## 🚪 监听地址与暴露面（v0.29.118 起）

面板对外**只走 Cloudflare 隧道**，所以自己的端口一律绑回环：

| 服务 | 监听 | 说明 |
|---|---|---|
| 面板两槽 | `127.0.0.1:8090` / `:8095` | 由 `PANEL_BIND` 控制（部署脚本与 compose 都设 `127.0.0.1`）；默认值仍是 `0.0.0.0` 兼容老部署 |
| Caddy | `127.0.0.1:8080` / `:20190` | 隧道 ingress 指向 8080 |
| Prometheus | `127.0.0.1:9090` | |
| Alertmanager | `127.0.0.1:9093` | gossip 端口 `9094` 已用 `--cluster.listen-address=` 关掉（单实例不需要，原来它绑 `0.0.0.0`） |
| cloudflared metrics | `127.0.0.1:<随机或配置的端口>` | **必须永远传 `--metrics 127.0.0.1:…`**：不传时 cloudflared 用自己默认的 `0.0.0.0:20241`，整个局域网都能 curl `/metrics` |

仍对局域网开放的两个（都是设计如此，别再"顺手收掉"）：Grafana `:3000`（匿名 Viewer，面板首页要嵌图）、演示用 whoami `:8091`。

**为什么面板不绑 0.0.0.0**：绑了等于把登录页、`/metrics`、`/badge.svg` 摊给整个内网。用户的实际访问方式是公网域名，收掉不影响使用。

## 🧱 容器都以 uid 1000 运行（Caddy 自 v0.29.118 起）

面板镜像在 `Dockerfile` 里钉了 `USER 1000:1000`；Caddy 在 `docker-compose.yml` 里以 `user: "1000:1000"` 运行。

**为什么 Caddy 还必须 `cap_add: ["NET_BIND_SERVICE"]`**：官方镜像给 `/usr/bin/caddy` 设了 file capability（`cap_net_bind_service=ep`，让非 root 能绑 80/443）。`cap_drop: ALL` 会把它从 bounding set 里拿掉，而带 file cap 的二进制在 exec 时要求该能力出现在 bounding set 中，否则直接 `exec /usr/bin/caddy: operation not permitted`。所以 `cap_drop: ALL` 与 `cap_add: [NET_BIND_SERVICE]` 必须成对出现。本项目只监听回环 `:8080` 与 `:20190`（都 >1024），这个能力实际用不上，纯为让二进制能启动。实测容器内 `CapEff=0`。

**换机器 / 重建前要 chown 的**：`caddy_data` 与 `caddy_config` 两个 volume 的 `caddy/` 子目录必须属于 1000，否则 Caddy 写不了 `autosave.json` 与 `locks`、起不来。`data/caddy-logs` 本来就该是 1000（面板与 Caddy 共享）。

**这张 Caddy 不存证书**：TLS 全由 Cloudflare 在边缘终结，Caddy 只监听 `127.0.0.1:8080` 处理明文 HTTP，`/data/caddy` 下只有 `instance.uuid` / `last_clean.json` / `locks`。所以「改 Caddy 用户会不会导致 ACME 证书失效」这个担心在这里不成立。

## 🔐 凭据只有一个出口：`src/core/redact.js`

state 里的密钥字段（`panel.pass` / `users[].pass` / `tunnels[].token` / `routes[].basicAuth.hash` /
`settings.cf.token` / `settings.alerts.hookToken` / `settings.notify.url` 与 `channels[].url|secret` /
`totp.secret|pending|recovery` / `tokens[].hash`）一律由 `redactState(state, { full })` 统一清空。
**新增密钥字段必须同步加进这个文件** —— 历史上漏过三次：导出漏了 CF Token 与用户 hash；备份下载干脆没脱敏；导入把用户密码抹成空。

三条硬规矩：

1. 任何「把 state 交给前端」的接口都要过 `redactState`；要全量就显式 `{ full: true }`，且调用方必须已校验 `role === 'admin'`。
2. 脱敏**只能在深拷贝上做**。早先一版写成 `copy.users = users.map(u => blank(u, 'pass'))`，而 `users` 是原数组引用 → 「看一眼导出」就把所有账号的 bcrypt 从 state 里抹掉，下一次 `saveState` 落盘即永久生效。
3. 脱敏数据回流必须沿用旧值。`/api/import` 回灌时，同名用户 / 同 id 隧道 / 同 zone 的凭据要 `if (!新值) 新值 = 旧值`，否则「导出（脱敏）→ 导入」这条正常流程会让账号登不上、隧道掉线 —— 跑一次 API 回归就会踩到。

---

## ⏱️ 三个「看起来实时」的接口其实是缓存

改这三个接口时要意识到返回值可能不是「此刻」的状态，别拿它当实时证据：

| 接口 | 口径 | 怎么要真值 |
|---|---|---|
| `GET /api/selfcheck` | 每 5 分钟的定时自检算完直接回填（`routes/monitor.js` 的 `primeCache`），响应带 `cached:true` 与 `ageMs`；启动 12 秒后首跑 | 加 `?nocache=1` |
| `GET /api/cf/certs` | 5 分钟 memo；过期后走 SWR —— 先返回旧值（带 `stale:true`）、后台补一次（`_certsRefreshing` 防并发重刷） | 等几秒再请求，或看 `stale` 字段 |
| `GET /api/versions` | 30 秒缓存（查 docker socket 要 200~340ms） | 等 30 秒 |

注意 cache key：`primeCache` 只回填「全部检查」那一档（key 为 `'|'`），带 `?scope=` 或 `?ids=` 的请求不会命中，会现场算 —— 这是有意的，别「顺手」把它也缓存掉。

---

## 🩺 前端改动怎么判断「渲染中断」（DOM 回归少几条 ≠ flaky）

概览页的 `refresh()` 外面包着 `try { … } catch { toast(...) }`，所以**任何一段渲染抛错都不会进 console**，只会让后面的卡片全部停摆。典型表现是 DOM 回归从 258 掉到 256/257，失败的是排在后面的那几条（`#auditBox svg`、`#grafanaCard .gframe`、`#statCaddy` 文案）。

排查顺序：
1. 看 `#statExits` 有没有值 —— 有值说明 `paintStats` 进去了，停在它中间某句；没值说明更早（`paintExits`/`paintRules`/`loadState`）。
2. 用 puppeteer 手动 `await refresh()`，返回 ok 也不能算数（内部 catch 吞了），要在 `page.evaluate` 里逐个读 `#statCaddy` / `#auditBox svg` / `.gframe` 是否渲染。
3. 常见真因是 **`const` 的 TDZ**：在函数第 2 行用了后面才 `const` 声明的变量 → ReferenceError → 被外层 catch 吞掉。2026-12-03 的 0.29.111 就这么翻了一次车。

## 📉 `cf_eventloop_p99_ms` 是噪声地板，别当延迟读

`src/core/metrics.js` 用 `monitorEventLoopDelay({ resolution: 20 })`，实测 **p50 恒等于 resolution** ——
这是 libuv 定时器的固有偏移，不是事件循环被阻塞：

| resolution | 空闲进程 p50 | 空闲进程 p99 |
|---|---|---|
| 20ms | 20.09ms | 21.07ms |
| 10ms | 10.08ms | 10.16ms |
| 1ms | 1.06ms | 1.08ms |

生产容器实测 p50 20.07 / p99 20.14 / max 23.59 —— 比**完全空闲**的 node 进程（p99 21.07）还低。
判断「面板卡了没有」要看 **p99 − p50**（正常 < 2ms）或换 `eventLoopUtilization`，**不要看 p99 绝对值**。
2026-12-03 曾把 20.3ms 当成性能问题追了一整轮，靠对照实验才翻案（同批查出的真问题见 v0.29.114：
`readAccess` / `securityAttempts` 每次同步读整份 access.log，securityAttempts 10 分钟窗要 106ms）。

## 🔍 改 Caddy 配置字段必须用 `caddy run` 验，`caddy validate` 会放过 unknown field

2026-12-03 给 Caddy 加超时时踩到的：照 Caddyfile 的写法写成

```json
"servers": { "main": { "timeouts": { "read_body": "30s", "idle": "120s" } } }
```

`caddy validate --config` **返回 0、一声不吭**，但 `caddy run` 立刻退出：

```
loading http app module: decoding module config: http: json: unknown field "timeouts"
```

Caddy 2.x 的 HTTP server 超时是**扁平字段**，不是 Caddyfile 那个 `timeouts` 子块：

| Caddyfile | JSON |
| --- | --- |
| `timeouts { read_body 30s }` | `read_timeout: 30000000000`（纳秒） |
| `timeouts { idle 5m }` | `idle_timeout: 120000000000` |
| `timeouts { write 30s }` | `write_timeout` ← **别设**，会掐断 SSE |

判断标准：

1. `caddy validate` 只验证 config adapter，**不深度解码 http app**，未知字段它不管；
2. 真正的验证是起一个一次性 Caddy（换个 8089/20299 端口）`caddy run` 一次，看 `/config/` 能不能读回来；
3. 设置超时时不要设 `write_timeout` —— `/api/logs/stream` 是长连接，写超时会把 SSE 掐断（实测 12 秒 83 行无中断才算过）。

### 🛟 state.json 损坏时会发生什么（v0.29.125 起）

`src/core/state.js` 的 `loadState()` 读不出来或 `JSON.parse` 失败时，**不再静默回落默认配置**，而是：

1. 把坏文件改名成 `data/state.json.corrupt-<ISO时间戳>`（留着取证，别手工删）；
2. 从 `data/backups/` 由新到旧逐份 `JSON.parse` 校验，**优先挑 routes/tunnels 非空的那份**写回 `data/state.json`（备份里也可能有坏的，必须逐份验）；
3. 写日志（`[state] 已从备份恢复配置：…`）+ 审计（动作「从备份恢复配置」，path `/state/recover`）+ 通知（事件 `stateRecover`）；
4. `/api/state` 返回 `recovery: {at, from, backupAt, routes, tunnels, corrupt, reason}`（没发生就是 `null`），概览页顶部据此显示红色提示条。

排查时记住三点：
- 真·首次启动（`state.json` 不存在）**不会**碰备份，行为不变。
- 备份全坏时仍回落默认配置，日志会写「备份里也没有可用配置」——这时只能手工找 `state.json.corrupt-*` 抢救。
- 体检的「状态文件」项现在会真 `JSON.parse` 一遍，并显示最近备份有多新（>7 天算提醒）。**以前它只查文件存在，内容坏了照样绿**。

## 🧱 构建镜像时：`.dockerignore` 是第一道锁，`tools/check-image.sh` 是第二道

`Dockerfile` 写的是 `COPY tools ./tools`，而 `tools/monitoring/{grafana-data,prometheus-data,alertmanager-data}` 是**监控运行数据**，不是源码 —— `grafana.db`（1.1MB）的 `user` 表里存着 admin 的口令 hash 与盐，`prometheus-data`（12MB）是全部指标历史。

- `.gitignore` 早就排除了这三个目录，所以 **CI 构建是干净的**：GitHub Actions checkout 出来的工作区里根本没有它们，公开镜像 `/app/tools` 只有 256K。
- 但**本地 `release.sh` 构建用的是工作目录**。2026-12-03 之前 `.dockerignore` 只排了 4 项，于是本地镜像 `/app/tools` 26M、`docker images` 里 499MB，那份 `grafana.db` 就躺在里面。
- 危险路径在 `release.sh --push-hub`：它推的是**本地构建产物**。这条路走一次，口令 hash 就上公开 Docker Hub 了（Docker Hub 侧确认过是 public、103 个 tag、匿名可拉）。

现在两道锁：
1. `.dockerignore` 排掉 `tools/monitoring/*-data/` 与 `tools/monitoring/data/`；
2. `tools/check-image.sh <镜像>` —— 镜像里不许出现这三个目录、不许出现 `*.db`/`*.sqlite*`、体积不得超 520MB。`release.sh` 在 `docker tag` 之后立刻调用，**不通过就 `die`**，升级与 Docker Hub 推送一起中止。

手动验一次：

```bash
bash tools/check-image.sh cf-tunnel-panel:0.29.126
#   ✓ 镜像干净：无运行数据、无数据库文件（108MB）
```

误判提醒：`docker images` 的 SIZE 列（499MB）把共享基础层也算进每个镜像，`docker image inspect --format '{{.Size}}'`（108MB）才是这个镜像自身的体积。**别拿前者判断“镜像变胖了”。**

### 🗂️ 设置页拆成三个脚本（v0.29.128）

改设置页的代码时别再只找 `settings.js` —— 它按功能拆过：

| 文件 | 装什么 |
|---|---|
| `src/web/assets/settings.js` | 站点/维护/安全/通知通道/Grafana/系统信息/卡片搜索/分区切换 |
| `src/web/assets/settings-security.js` | 二次验证 TOTP、用户与权限、面板登录、API 令牌 |
| `src/web/assets/settings-ops.js` | 域名到期表、配置即代码、版本回滚、首次配置向导、异地备份 |

三个脚本由 `src/core/paths.js` 的 PAGES 里 `extra: ['settings-security', 'settings-ops']` 挂上去（和 `/` 页挂 `tunnels.js` 同一个机制），共用全局的 `$ / api / toast / esc / loadState`。

`settings.js` 里仍有 `let ST`（state 缓存），**只有它自己的 IIFE 内部能用**；搬出去的代码不要引用 `ST`，要用就自己 `await loadState()`。

### 🕳️ `.then(...).catch(() => {})` 会静默吞掉 ReferenceError

`settings.js` 里曾有一行 `const tp = (S.settings && S.settings.totp) || {};` —— `S` 从来没定义过。它在 `loadState().then(...)` 回调里，而那个 promise 链末尾挂着 `.catch(() => {})`，于是 ReferenceError 被吃掉，**后面三行（TOTP 卡片切换、恢复码计数、`loadUsers()`）从此再也没执行过**，页面不报错、console 干净、测试也没抓到（v0.29.128 才发现并修掉）。

规矩：`then` 回调里不要出现裸变量名；`catch` 至少要 `console.warn`，别一律静默。
