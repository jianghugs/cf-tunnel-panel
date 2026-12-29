# Changelog

按日期倒序。功能细节与实测数据见 [docs/ROADMAP.md](docs/ROADMAP.md)。
本文只保留最近 40 个版本；更早的 262 个版本见 [docs/CHANGELOG-archive.md](docs/CHANGELOG-archive.md)。

## v0.29.178

**修复：封禁看板「近 24h 请求量」统计偏少**
- 修复 `GET /api/security/bans` 的 24 小时请求量只扫描当前访问日志尾部 2MB、高流量下漏计大部分请求的问题。
- 新增 `src/core/banstats.js`：流式扫描当前访问日志，并合并 24 小时窗口内的轮转 `.gz` 归档计数；只统计访问日志、按 IP 精确匹配并排除窗口外旧记录，轮转归档首次解压后按文件指纹缓存 IP 时间戳索引，后续窗口计数不再重复解压；结果带 30 秒短缓存（最多 8 个 key）。
- 接口响应结构与原有字段保持不变；新增 `test/unit-banstats.test.mjs`，覆盖「当前日志超过 2MB + 轮转归档跨窗口」、旧归档/非访问日志/相似 IP 误命中排除、空列表与缓存行为。
- 生产日志实测：`61.128.209.254` 旧口径仅统计 577 次，新口径近 24h 约 5349 次；冷调用约 1.5s，缓存失效后重扫约 0.3s，30 秒缓存内即时返回。已通过单测、依赖检查、i18n/OpenAPI/告警检查与 ESLint。

## v0.29.177

**观测页新增「IP 封禁看板」**
- 「观测」页新增通栏「IP 封禁看板」卡片（位于「访问统计」下方、「可疑访问」上方）：
  - 顶部摘要显示当前封禁总数（手动 X 个 · 自动 Y 个），并显示当前自动封禁规则（登录路径时间窗、阈值、封禁时长）。
  - 表格列出**当前生效的所有黑名单条目**（不只限于近期发过请求的 IP）：IP/CIDR、封禁方式（自动封禁附触发次数 / 手动封禁）、封禁时间与剩余自动解封倒计时（手动显示不自动解封）、近 24h 请求量与最后请求时间。
  - 支持单条「解封」（同步清除黑名单与 autoBans 记录）、顶部输入框直接「封禁 IP」（支持回车）、「刷新」与带二次确认的「全部解封」（一次清空手动黑名单与自动封禁）。看板每 20 秒自动刷新倒计时。
- 新增只读接口 `GET /api/security/bans` 与 `POST /api/security/clear-bans`（已同步 OpenAPI 文档与中英文词典）。

## v0.29.176

**修复：autoBan 把正常网页限流的 429 误判为攻击封禁（误封）**
- `autoBan` 的 429 统计改为**只针对登录口路径**（`loginLimit.paths`，如 `/panel/login`、`/api/login`）。普通网页/图片批量加载触发全局 30/s 限流产生的 429 不再计入可疑次数，避免正常用户被自动封禁 24 小时（2026-12-29 `14.104.24.74` 误封根因）。
- 撞登录 API（`/api/login` 等）的 429 仍会正常计入并触发自动封禁；「可疑访问」页统计口径保持 401/403 不变。
- 手动解封接口 `/api/security/allow` 现在会同步清除该 IP 在 `autoBans` 里的记录；手动封/解封写回 `ipDeny` 统一用逗号分隔（与设置页一致）。

本次上线同时将线上全局 IP 黑名单 `ipDeny` 与 `autoBans` 清空。

## v0.29.175

**安全**
- 修复 IP 黑名单「粘连」隐患（高危）：autoBan 写 `ipDeny` 改用逗号分隔；设置页「全局 IP 黑名单」改 `<textarea>`，填/存时规整为逗号分隔；`parseCidrs` 改用 `net.isIP` + CIDR 段数与前缀范围真校验（粘连 IP / 非法 IP / 越界前缀在保存落盘前拦截）。
- 登录口防护顺序：`loginAllow`（IP 白名单 403）移到 `loginLimit`（429）之前 —— 非白名单 IP 直接 403，不占用限流桶、也不产生大量 429 稀释封禁统计（真 Caddy 实测非白名单 15 连请求全 403，白名单前 10 到上游后 2 次 429）。
- `autoBan` 可疑状态码纳入 **429**（通过 `include429` 仅 autoBan 开启；「可疑访问」页仍按 401/403 统计），撞库触发限流也会被自动封禁。

**性能与体验**
- `/api/cf/ingress`：默认只查面板在用的隧道（按 `tokenTunnelId`）并并发拉 configurations（冷请求由串行 9 条约 10–20 秒降到约 1–2 秒，修复隧道卡片「CF 侧」加载 499）；带 `?all=1` 可返回全量。
- 命令面板「Prometheus 指标」改跳 `/monitor`（原 `/metrics` 仅回环可看，公网点击必 404）。

**仓库与镜像维护**
- 新增 `tools/prune-dockerhub.js` 与 `tools/prune-ghcr.js`：registry 只保留最新 3 个版本（含浮动别名与各自附属版本）。
  - Docker Hub 清理已接入 release workflow（复用现有 DOCKERHUB_TOKEN，每次构建后自动执行）。
  - GHCR 清理读 `secrets.GHCR_CLEANUP_TOKEN`（个人 packages 需 delete:packages PAT）；未配置时打印提示跳过，不影响发版。也可本地 `GH_TOKEN=... node tools/prune-ghcr.js` 手动执行。
- `tools/release.sh` 旧镜像回收时顺手 `docker image prune -f` 清理本地悬空镜像。

## v0.29.174

**隧道出口卡片：恢复「CF 侧」ingress 行 / 「改成 :8080」按钮**
- 修复 `cfIngressRow()` 匹配：`/api/cf/ingress` 的 id 是 Cloudflare 隧道 UUID，而面板隧道是 8 位短 id；改为按 `t.tokenTunnelId` 匹配，CF 侧公共主机名 → 服务指向重新显示在每条隧道卡片上。
- 「改成 :8080」按钮的 `data-cfset` 改传 CF 隧道 UUID（原来传短 id，调 `/api/cf/tunnels/<uuid>/ingress/service` 会 404）。

## v0.29.173

**概览 / 代理规则 UI 精简与口径统一**
- 概览去掉顶部重复的「隧道出口」迷你卡（只保留下方完整列表），「流量趋势」整行通栏。
- 概览「路由」卡改为前 3 条预览（不再复刻代理规则页的整张 9 条表），删除重复的「主机」列，附「查看全部 N 条规则 →」。
- 「生效规则」改为启用的业务规则数（9，原来显示 caddy.routeCount=13 含全局防护）；「Caddy 分流」副标题写明「已下发 13 条路由（9 规则 + 4 全局防护）」，侧栏改称「已下发 13 条路由」。
- 代理规则页：按域名反查归到某隧道下的分组加注「按域名归属 · 规则本身是全局的」；详情「所属出口」区分「已绑定」「全局（按域名归到 …）」「全局（所有出口）」。

## v0.29.172

**新建出口 · 命名隧道表单**
- 「Tunnel Token」输入框从 password 改成普通文本框（等宽字体、禁用拼写/自动纠正）—— 之前 Edge 密码管理器会把保存的面板密码自动填进这个框，覆盖粘贴的 token。
- 前端先校验 token（base64 JSON `{a,t,s}`）并实时显示结果：格式不对给出原因；格式正确显示「将接入隧道 <id>（账户 …）」，粘贴整条 `--token` 命令会自动提取。
- 命名隧道模式加提示：这里只给已有隧道挂本机连接器、不会建新隧道；附链接 `/tools?quick=1` 自动展开「一键新建出口」。

## v0.29.171

**命令面板（Ctrl+K）修复**
- 点击条目没反应：click 处理里用了 `renderPalette()` 的局部变量 `box` → `ReferenceError`。改为渲染时写 `data-i`、点击按 `Number(it.dataset.i)` 走 `go()`。
- 「重启全部出口」永远滤空：`t.mode === 'token'` 是旧名 → 改成 `'named'`。
- 「新建规则」只是跳到 /rules：改为 `/rules?new=1`，落地后自动打开「添加域名」弹窗。

**设置页 · Grafana 卡 UI**
- 「开启嵌入」把 `.chk` 加在了 `<label>` 上（被压成 18px，文字竖排）；改成 `<input class="chk">` + `<label class="inline">`。
- 该卡 14 个字段的 `<label class="field"><span>…</span>` 统一成 `<div class="field"><label>…</label>`。

## v0.29.170

**前端：设置页「有还没保存的改动」误报**
- 「未保存」不再是一声 input 就标脏，改为和基线快照比较（`settingsSnap()`）：`fill()` / 各卡片加载完后拍基线，
  只有当前值 ≠ 基线才算脏。改了又改回去、卡片级单独保存（域名到期表 / 异地备份 / 用户 / 令牌）后都不再误报。
- 密码框与 `#panelUser` 不进快照：浏览器（Edge）把登录时保存的凭据自动填进「面板登录」那两个框会触发 input，
  以前一进设置页就被标成「未保存」→ 点左边切换分区就弹确认。现在不会了。
- 「强制二次验证」这个点一下即生效的开关：保存成功 / 失败回滚后重拍基线。

**自检：长期 `warn 1` 的误报**
- 「规则数一致」拿「业务规则条数」跟 `caddy.routeCount`（含 ipDeny / 全局限流 / loginLimit / loginAllow 4 条全局防护）比，
  永远差几条 → 一直 warn。改成用 `buildCaddyConfig().routes.length - 1` 算期望值。
- 顺带：本地条数改用 `enabled !== false`（原来写的 `!x.disabled` 字段根本不存在）。

## v0.29.169

**安全加固（两轮代码审查）**
- 登录页反射型 XSS（`?next=` 未转义，可注入 HTML 属性）+ 已登录时的开放重定向：统一 `safeNextPath()` 校验并 `escHtml` 输出。
- `/api/ws-test` 的 SSRF：`body.path` 归一成以 `/` 开头（`@evil.com/x` 不再能把 URL 的 host 顶掉）。
- `/api/rules/test`：只读账号只能测「配置里已有的上游」（原来能拿它当内网探测器）。
- 面板 API 限速的 key 改用真实客户端 IP（原来用 socket 地址，经 Caddy 全是 127.0.0.1 → 全体共用一个桶）。
- 只读权限收紧：`/api/access(.csv)`、`/api/security/attempts` 归 `logs` 权限点；`/api/caddy/config`（含 basic_auth hash）归 `rules` 权限点。
- 畸形 cookie 不再 500；`panelTitle` 在 `<title>` / 登录页补转义。

**日志**
- `caddy.log` 不再被主动健康检查的 `status code out of tolerances` 刷屏（5.5 小时 18k 行 / 占 88%）：logging 的 exclude 里加上 `http.handlers.reverse_proxy.health_checker.active`（检查照跑，只是不落盘）。

## v0.29.168

- **代理响应安全头补齐**：原来只有 HSTS，现在每条路由还带 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: SAMEORIGIN`（被面板 iframe 嵌入的 Grafana 例外，不带 XFO）。
- **`/v1` 规则级限流**补回：`demo.jianghugs.shop /v1*` 单独 10 rps（之前只剩全局 30/s）。
- **规则超时**：8 条规则 `timeoutSec` 从 0 设为 120s（上游响应头超时）。
- **安全**：`security.requireTotp` 打开（管理员必须开二次验证）。
- Cloudflare 侧（同步已改）：`always_use_https=on`、`min_tls_version=1.2`、`security_level=high`。

## v0.29.167

- **登录口限速（新）**：`security.loginLimit` —— 对登录路径按 client IP 每分钟限次（默认 `/panel/login,/api/login`，10 次/分，超了 429；需 `CADDY_RATELIMIT=1`，线上已是）。设置 → 安全 加了开关 / 路径 / 次数。
- **登录口 IP 白名单（新）**：`security.loginAllow` —— 对指定 path 做「不在名单的 client_ip → 403」（Caddy `not` 匹配器，只挡这些 path，其它不受影响）。线上配置：`/panel/login` 白名单 `192.168.0.0/16`，挡公网撞库（wb-proxy 的 /panel/login），局域网放行。设置 → 安全 有开关 / 路径 / IP·CIDR。
- **Caddy 下发报错中文化**：概览 KPI 不再显示英文 `fetch failed`，改成「连不上 Caddy 管理口（URL）」。
- 上一版状态里手工设的 `rateLimit.enabled/rps30`、TOTP 已开启、`loginLimit` 等，这次随镜像正式支持并保住（保存设置不会再丢这两个新键）。

## v0.29.166

- **设置页改「左导航 + 右内容」**：22 个小节不再挤在顶部两行 chip 里，改成左侧 216px 分组竖排导航（常用 / 通知 / 登录与访问 / 数据 / 集成 / 进阶默认折叠）；点当前项自动展开所在组；`#sec-xxx` 锚点、搜索框照旧，<900px 折成单列。
- **主侧栏「设置快捷」**：原来「设置」下面那 6 个 subgrid 小链接挪进 `.nav` 的「设置快捷」组（站点 / 安全 / 通知 / 登录与用户 / 备份 / 集成，带图标），不再重复。
- **多 zone 支持**：新增 `cfZones()` / `zoneOfHost()` / `zoneIdForHost()`（token 能看到的全部 zone，10 分钟缓存）—— 建隧道、加公共主机名、一键加域名、DNS 查/建/删 全部按 hostname 后缀找 zone，不再写死 `cf.zoneId`；`/api/domains/zone` 返回 `zones: [...]`；前端「添加域名」「新建隧道」「DNS 记录」都加了域名下拉（4 个 zone 都能选）；`cf.zoneId` 仍当默认兜底。

## v0.29.165

- **补多 zone 证书看门狗的单元测试**：新增 `test/unit-certwatch-zones.test.mjs`（zoneList 全量/去重/zoneId 兜底/`/zones` 挂了降级，collectCerts 跨 zone 汇总、单 zone 失败不影响别的、没 expires_on 走 TLS 实测、没 hosts 给 no host）。
- 修 CI「单测覆盖率门禁」失败：v0.29.164 新加的 zoneList/collectCerts 分支没测试 → c8 掉到 lines 55.43 / funcs 44.77 / branches 64.39。补完测试后 lines 61.88 / funcs 50.72 / branches 69.2，全部回到基线之上。

## v0.29.164

- **证书看门狗支持多 zone**：`collectCerts()` 不再只盯 `settings.cf.zoneId`，而是用 `/zones` 列出这张 token 能看到的全部 zone 逐个拉 `certificate_packs`（单 zone 失败不影响其它），每条证书带上 `zone` 字段—— 现在 4 个 zone 的 8 张证书都在「证书与域名到期」里。
- **域名到期补齐**：加 `jianghugs.cv`、`jianghugstore.cv`（RDAP 查得 2027-12-11），4 个域名到期日现在都填了。
- 小修：`certwatch.collectCerts()` 里 TLS 探测失败时空值的处理沿用 v0.29.159 的 null 保护（不再把 null 当 0 天）。

## v0.29.163

- **修 IP 黑名单/白名单在隧道后不生效**：Caddy 的 `trusted_proxies` 原来只有 Cloudflare 网段，但 cloudflared 在本机、Caddy 的 TCP 对端是 127.0.0.1 → `client_ip_headers` 不生效（访问日志里 client_ip 也是 127.0.0.1）。现在 `trusted_proxies` 补上 `127.0.0.1/32`、`::1/128`，并把匹配器从 `remote_ip` 换成 `client_ip`（v0.29.163 实测：带 `CF-Connecting-IP: 123.207.41.190` 的请求 403，正常 IP 200）。
- 黑名单 `123.207.41.190/32` 因此真的生效（上一版写进去了但其实没匹配上）。

## v0.29.162

- **自动封禁**：设置 → 安全 新增「自动封禁」——开关 / 阈值（默认 20 次）/ 窗口（10 分钟）/ 封禁时长（24 小时）/ 排除路径（默认 `/v1`）。leader 每 5 分钟统计窗口内 401/403 超阈值的 IP → 写进 `security.ipDeny` → 下发 Caddy + 写审计 + 发一条 `authScan` 通知；到期自动解封；内网/127/::1 永不自动封。
- **API 路径不计入**：`securityAttempts()` 新增 `excludePaths` —— `demo.jianghugs.shop/v1` 的 401 是正常协议行为，默认被排除（可在设置里改）。
- 「观测 → 可疑访问」里自动封的 IP 标「自动封禁」，仍可一键解封。
- 手动黑名单已加入 `123.207.41.190/32`（12-21~12-22 撞库 1 万次 `POST /panel/login` 的来源 IP）。

## v0.29.161

- **修复自检在滚动升级后停摆**：每 5 分钟的 `runSelfcheckQuiet` 原来只在 `server.listen` 的 `if (lease.isLeader())` 分支里 `setInterval`；滚动升级后实例都是先以 standby 启动、再由 `onPromote → startLeaderWork()` 接管，这条路径没挂自检 → 自 18:02:36 后 `data/selfcheck/last.json` 不再更新。现在 `armSelfcheck()` 在 `startLeaderWork()` 里调用（首轮 12 秒延迟，之后每 5 分钟），接管成 leader 的实例也会开始自检。

## v0.29.160

- **UI 改版（v6 设计）**：三层配色 token —— 青花（默认）/ 水墨 / 宋瓷，每套含浅色与深色（`html[data-theme=dark]` + `html[data-palette=shuimo|songci]`）；默认浅色（不再跟系统暗色）。
- **左栏重做**：群青底 v6 侧栏（品牌 / 搜索 / 系统状态块 / 面板·工具·系统分组 / 热门规则 24h / 设置分组 / 账号区 / 主题·语言）；`<html data-theme="light" data-palette="qinghua">`。
- **总览**：KPI 四卡带图标、流量趋势改面积图、新增紧凑出口卡、路由表 v6 化（域名/路径/名称/主机/上游/限流/24h）。
- **代理规则**：v6 表格 + 搜索/分段筛选 + 选中行详情卡 + 模拟匹配卡；修复命中徽标与 /api/match 结果读取。
- **设置**：新增「外观」小节 —— 三套配色 + 浅/深切换（localStorage，即时生效）。
- 登录页 / 监控 / 观测 / 工具箱 / 首次配置页头统一为新外壳。

## v0.29.159

- **修复证书到期指标误报**：`cf_cert_days_left` / `cf_domain_days_left` 在 `daysLeft` 为 `null`（Cloudflare 不返回 expires_on 且 TLS 实测失败）时，`Number(null) === 0` 会被当成「0 天后到期」，导致 16:10 的 CertExpiringSoon(critical) 误报。现在 null 直接跳过，指标回到 `-1`。
- **通配证书的 TLS 实测改用真实子域**：`*.jianghugs.shop` 之前只探 apex / www（无 DNS）→ ENOTFOUND、daysLeft 永远 null；现在优先用 routes / tunnels 里在用且匹配证书的 host（如 grafana.jianghugs.shop），实测 daysLeft 40 天（2027-02-01 到期）。

## v0.29.158

### caddyFail 误报：只在真的带 error 时才告警
- `src/core/monitor.js`：`seenCaddyOk && !caddy.ok` 加 `&& caddy.error`。真正的下发失败一定带 `caddy.error`（pusher.js 里写 `e.message`），error 为 null 只可能是刚被提升为 leader、第一次 `pushCaddy()` 还没回来的初始态（`caddy = {ok:false,error:null}` 初始值）。
- 之前每次蓝绿滚动升级都会发一条「Caddy 配置下发失败 / 未知错误」（notify.jsonl 里 12-01～12-09 几十次，12-23 三次发布各一次），实际并没有失败。

## v0.29.157

### 面板自己的 IP 归属对上了：「反复试探」告警不再把所有人算成 127.0.0.1
- `src/core/insight.js` 新增 `accessLogIp(o)`：先按**大小写不敏感**找 `CF-Connecting-IP`（Caddy 写成 `Cf-Connecting-Ip`，旧的 `headers['cf-connecting-ip']` 永远取不到）→ 再 `client_ip`（非 loopback）→ 最后 `remote_ip`。
- `securityAttempts` 的 byIp、访问日志列表的 `ip`（`readAccess`）、`sharestats` 的 IP 三处都改用它。之前一律取 `remote_ip`（走隧道时是 cloudflared 的 127.0.0.1），20 条来自不同 IP 的 401 被塞进一个桶，刚好凑到「10 分钟 ≥20 次」误报。
- 实测（24h 窗口）：byIp 现在是 `123.207.41.190` 834 次、`203.0.113.90` 10 次……不再是一整块 127.0.0.1。

## v0.29.156

### 限流按真实访客 IP 分桶（不再全体共用一个桶）
- `src/core/caddy.js`：规则级与全局限流的 `key` 由 `{remote_host}` 改为 `{http.request.header.CF-Connecting-IP}`（新增 `RL_KEY` 常量）。
- 之前经 CF 隧道时 caddy 对端是 cloudflared（127.0.0.1），`{remote_host}` 让所有客户端共用一个桶——设 5rps 就等于全网 5rps。
- 与 v0.29.155 的 X-Real-IP 同源（Cloudflare 写的 CF-Connecting-IP）；直连（无该头）时键为空串，仍共用一个桶，只影响本机。
- `docs/RATELIMIT.md` 同步更新。

## v0.29.155

### 上游能看到真实访客 IP 了
- `src/core/caddy.js`：规则默认的 `X-Real-IP` 由 `{http.request.remote.host}` 改成 `{http.request.header.CF-Connecting-IP}`。
- 原因：走 Cloudflare 隧道时 caddy 的对端是 cloudflared（127.0.0.1），`remote.host` 永远是它 → 上游收到的 X-Real-IP 全是 127.0.0.1，登录限流/审计/「反复试探」统计挤进同一个桶（线上实测 wb-proxy 的「10 分钟内被拒 33 次」整批记在 127.0.0.1 名下）。
- 直连（没有 CF-Connecting-IP）时该头为空，上游会退回去看对端地址，行为与从前一致；单条规则仍可在「请求头」里覆盖（`headersReq` 优先级更高）。
- 实测：caddy 2.11.9 没有 client_ip 占位符（`{http.request.client_ip}` 会原样输出），`{http.request.header.CF-Connecting-IP}` 可取到真实 IP；caddy 只听 127.0.0.1，外部只能经 Cloudflare 进来，该头不能被公网伪造。

## v0.29.154

### 只读账号不再能读「管理面」数据
- `src/core/perm.js` 新增 `READ_POINTS` 表，插在「GET 一律放行」之前：审计日志（`/api/audit*`、`/api/logs*`、`/api/caddy/log`、`/api/client-errors`）归「日志与审计」点，备份列表（`/api/backups*`、`/api/config*`）归「备份与回滚」点。
- 实测：viewer 打审计/备份 = 403「没有权限：需要「日志与审计」/「备份与回滚」权限」；operator 看得到审计、看不到备份；admin 全通。审计里带着别人的 IP 与操作痕迹，不该给只读账号。
- `/api/sessions` 保持原样 —— 它本来就按角色收窄成「只返回自己的会话」。

### 概览首屏少 7.9KB（gzip）
- `tunnels.js`（22KB、gzip 7.9KB）不再写进概览的同步脚本，改由 `overview.js` 在 DOMContentLoaded 末尾动态注入；`tunnels.js` 的初始化由 `DOMContentLoaded` 改成 `boot()` + `readyState` 判定，两种时序都能起来。
- 出口列表、全部启动/停止、出口流量表行为不变（浏览器实测：出口卡片 2 张、注入成功、控制台 0 报错）。

验证：check.sh 全绿（requires/i18n/openapi/alerts/eslint）；DOM 266/266；API 473/473（跳过 13 条 Caddy 边缘）；临时实例 8194 上 admin / operator / viewer 三种角色逐接口核对。

## v0.29.153

- 手动「立即备份」失败时也推通知：原来只有一行面板日志，定时任务那条路早就有通知 —— 而点「立即备份」的时候往往正是要做危险操作之前，失败没感知最致命
- 「备份能不能恢复」进一键体检：新增第 18 项「备份恢复演练」，读 `data/restore-drill.json`（crontab 每周日 04:00 跑 `tools/restore-drill-cron.sh`）；没跑过、跑失败、超过 9 天没跑，三种都报警
- 异地备份保留 7 份 → 30 份（每份约 100KB，总共约 3MB）：保留 7 天意味着数据被慢慢加密破坏时，7 天后原始版本一份不剩
- 新包体积比上次少 40% 以上推通知：备份成功但数据可能在悄悄少（backups/ 被轮转、state 变空、audit 归档），静默变小的包最像「没事」
- HANDOVER 补两条盲区：备份包**不含** SSH 私钥（整机重建后推送链路是断的）、目标机旧包不跟着走（别把新旧包混成一段连续历史）

## v0.29.152

- 修一处漏写：设置页的「立即备份」不走定时任务回调，成功时只写了 `lastRunAt`，所以 `cf_remote_backup_last_ok_seconds` 一直是 0，新加的 `RemoteBackupFailing` / `RemoteBackupNeverOk` 会误报「从没成功过」。现在手动触发同样刷新「最后一次成功」。
- `HANDOVER.md` 补一条运维坑：`alerts.yml` 是 bind mount 进 `cfp-prometheus` 的，改完必须 `docker kill -s HUP cfp-prometheus` 重载（Prometheus 的 `/-/reload` 没开，POST 回 403）。

## v0.29.151

- 异地备份失败现在看得见了：新增 `lastOkAt`（最后一次**成功**的时间）与 `cf_remote_backup_last_ok_seconds` 指标，补两条告警 `RemoteBackupFailing`（48 小时没成功）与 `RemoteBackupNeverOk`（跑过但一次没成），失败时还会推一条通知。此前只记 `lastRunAt`，备份每天跑、每天失败也照样刷新，`RemoteBackupStale` 永不触发。
- 备份包纳入 `audit/`：审计日志是唯一无法从 state 快照重建的凭据。
- 新增 `tools/restore-drill.sh`：从目标机拉最新包 → 隔离端口起临时实例 → 断言 `/healthz`、登录页、规则/隧道/用户数量、启动日志无异常，退出码 0 才算备份可用。默认不还原 `sessions.json`（旧会话不留活口）。
- `HANDOVER.md` 补第 11 节《灾难重建》：重建顺序、恢复后必验四件事、以及备份包**不含**什么（镜像 / Cloudflare 云端 DNS 与 ingress / 监控栈数据 / 证书）。

## v0.29.150

### 安全
- 异地备份推送到远端的文件强制 `600`：此前 `dd` 建出来的文件是 `644`，而备份里含 `state.json`（Cloudflare token、账号口令 hash、通知通道 secret），同机其他账号可直接读走
- 远端权限收不紧即判本次备份失败并报错，不再静默留下 644 文件

## v0.29.149

- 监控页新增「前端异常」卡：展示浏览器侧脚本崩溃/资源加载失败/未处理 Promise，接上已有的 `/api/client-errors` 上报链路（此前只有接口没有界面）
- 备份去重不再只跟最后一份比，改为扫最近 10 份；`cache-warm`、`panel-slot` 两类模板化自动备份每类只留 2 份、10 分钟内只写一次，避免挤掉 `routes`/`tunnel`/`settings` 真快照
- 修正备份原因解析正则（原来最左匹配连时间戳一起抓，噪音裁剪实际失效）
- `ops-agent.sh`/`cron-status.sh` 统一 `cron.log` 属主，避免面板以 uid 1000 append 时静默失败

## v0.29.148

可观测性与测试底座

- 前端异常自动上报：window.onerror / unhandledrejection / 资源加载失败 → data/logs/client-errors.log，监控页可查；带脱敏与限速，免登录入口只接受同源页面
- 分享审计补上对象：记「name → upstream · N 分钟 · token 前 6 位」
- cron 日志合并到 data/logs/cron.log
- shares.js 拆出 selftest.js（/api/ws-test、/api/curl、/api/logs/download）
- 新增交互冒烟 test/e2e-ui.cjs（真点按钮），tools/local-e2e.sh --ui 一条命令跑通
- API 套件上游改用进程内桩，不再依赖 demo 的 whoami 容器

## v0.29.147

总览与移动端 P0 修复：
- 概览「出口与规则」按出口分组（组头显示出口名/条数/状态），未绑定域名单独成组；分组按隧道绑定的域名反查，与 /rules 页口径一致
- 移动端横向溢出：观测页表格单元格允许换行、出口卡长域名可断行、隧道错误提示标签可换行
- 出口历史图 6px 窄柱点击区扩到约 20px
- 统计口径拆开 5xx 与 4xx（原来 4xx 探测混在「错误率」里，显示 20% 虚高）
- 出口在线历史：几乎满员时不再涂满整块面积，结论与掉线时刻写在图上方，图保留
- 最近日志：连续重复行合并为「×N」

## v0.29.146

修复：英文界面下 10 条文案一直是中文

`src/core/i18n.js` 里 `EN_V0900`（预热提示 7 条）与 `EN_V0890`（域名到期自动查 3 条）
定义了却没写 `Object.assign(EN, …)`，整段字典段从未并入字典 —— 英文模式下
预热横幅的正文/按钮、域名到期提示的说明与按钮仍是中文。

清理死代码
- `src/web/assets/rules.js`：删 `TEMPLATES`（16 行，0.29.133 撤掉模板入口后零引用）
- `src/core/notify.js`：删未使用的 `let notifySeq = 0`（记录用的是 Date.now()）
- `src/web/assets/app.js`：删无人调用的 `tunnelUrl()`
- `src/server.js`：`const _restored = session.init(...)` 改裸调用（保留初始化副作用）
- `src/web/assets/app.css`：删已无引用的 `.badge-n`（两处）、`.rule-b.adv`、
  `.rule.dragging/.dropbefore/.dropafter`（拖拽排序遗留）、`.mobile-sticky`、`.spacer`，
  `.msg a,.msg .lnk` 收窄成 `.msg a`

自检加固
- `tools/i18n-check.js` 新增第 5 项检查：定义了 `EN_*` 字典段却没有
  `Object.assign(EN, …)` 直接判失败，这类「译文静默失效」以后自检就能拦住

## v0.29.145

- **单测覆盖率进 CI 门禁**：`tools/coverage.sh` 现在同时出 `coverage/coverage-summary.json`，新增 `tools/cov-gate.js` 与 `test/coverage-baseline.json`（lines 57% / functions 46.15% / branches 65%，容差 1），`ci.yml` 新增 `coverage` job —— 以后顺手删单测、覆盖率掉过线，PR 直接红。
- **CI job 名更正**：DOM 断言条数从「241 条」改成「266 条」。
- **文档与界面重新对齐**（中英两份 README）：页面表标注「隧道出口」已并入总览（`/tunnels` 302 到 `/`）；代理规则改成「域名映射」的实际形态（添加域名 / 模拟匹配 / 保存映射 / 更多 ▾ 里的粘贴导入与复制全部）；快速上手第 ② 步改成「粘贴导入」而不是已下线的「模板 + 添加规则」；排障表里「上下移」的说法改成「把路径收窄或用添加域名」；监控告警行跳转链接由 `/tunnels?focus=` 改成 `/?focus=`。
- **顺手纠正一条旧结论**：审计日志本来就有 30 天保留期（`PANEL_AUDIT_DAYS`，每小时清理一次），本次**没有**新增保留策略。

## v0.29.144

### 修正
- 英文界面 8 处译文被后写段覆盖回中文语序/错时态：隧道出口（Tunnel→Tunnels）、上游地址（Upstream→Upstream URL）、关闭/开启二次验证（Disabled/Enabled 2FA→祈使式）、证书到期、首次配置向导、立即预热、RDAP 长句
- 补 8 条未收录中文（命令面板说明、保存映射、导入、域名体检说明、同步到 Alertmanager 等）
- i18n 自检把「碎片词表」EN_V1230 从覆盖漂移判定里排除（'合计'→sum、'次'→times 与整句不同属正常）：覆盖漂移 20 → 0

### 变更
- `CHANGELOG.md` 302 个版本段瘦身：主文件保留最近 40 版，其余 262 段（v0.1.0 起）移入 `docs/CHANGELOG-archive.md`
- 规则页「粘贴导入」支持 JSON 数组批量导入，并按「同名或同域名+路径」去重跳过（防同域名同路径两条打架）
- 规则页「更多 ▾」新增「复制全部」：一键把当前所有映射复制成 JSON（口令不入剪贴板）

### 修复（测试）
- 体检断言允许 `skip` 状态：0.29.107 起 skip 是合法状态，此前只因生产环境没有 skip 项才碰巧通过

## v0.29.143

- 升级内置 cloudflared：2026.10.7 → 2026.11.2（与 VPS 侧运行版本对齐，消除新版协议兼容隐患）

## v0.29.142

- `tools/ha-up.sh` 也补上 `alertmanager.yml` 挂载：0.29.141 只改了 `tools/rolling-upgrade.sh`，可实际发版走的是 `ha-up.sh --upgrade`，结果容器里没有 `/monitoring/alertmanager.yml`，体检那项一直是 `skip`。补上后两色重排一次，体检「告警回调令牌一致」正式变成 ok（两边一致 c0195bc6…），17 项全绿。

## v0.29.141

- 覆盖率第一次有真实基线：新增 `tools/cov-v8.js`，直接读面板进程自己吐的 `NODE_V8_COVERAGE`（不靠 c8 猜），算服务端行/函数覆盖。首次量出来：行 78.6% / 函数 76.9%，最低的是 `src/routes/cf.js` 40.6%、`src/routes/domains.js` 42.4%、`src/core/remotebackup.js` 45.7% —— 这三块正是"只在特定操作下才会跑到"的部分，以后要清就从这儿下手。
- CF 侧 ingress 面板能看也能改了：新增 `GET /api/cf/ingress`（一次列全每条命名隧道的 hostname → Service，20 秒缓存）与 `POST /api/cf/tunnels/<id>/ingress/service`（改指向）。以前面板只能加/删公共主机名，改指向必须去 Cloudflare 后台——「域名指到 8091、面板里怎么调都不生效」就是卡在这一步。出口卡多了「CF 侧」一行，**只有面板里确实有该域名规则**时才给「改成 :8080」按钮（没规则的直连端口只标注不动手，避免改完 Caddy 404）。
- 体检新增「告警回调令牌一致」：令牌是面板随机生成的，`alertmanager.yml` 里那份是手抄的，两边不一致时 Alertmanager 发的每个告警都会被面板 403 掉、外侧只当"对方收下了"，整条告警链静默失效。设置页新增「同步到 Alertmanager」一键写入（先备份到 `data/backups/alertmanager-*.yml`，再让 Alertmanager 热加载），并把 `alertmanager.yml` 挂进面板容器（compose 与 `tools/rolling-upgrade.sh` 各加了一行 `-v`）。
- 四个前端资源（`monitor.js` / `settings.js` / `settings-ops.js` / `settings-security.js`）属主从 root 改回 1000:1000，并在 `tools/release.sh` 加了属主前置检查——宿主机用 root 改过文件后，容器里再写就是 EACCES。
- API 测试里「上游探活（通）」原来写死 `127.0.0.1:8091`（demo whoami 那个容器），清理无用容器后这条断言必红，改成探面板自己在听的端口。

## v0.29.140

## 0.29.140

### 修复
- 触屏命中区：规则页的复选框、折叠箭头、「操作 ⋯」按钮点击热区扩到 44×44（伪元素扩热区，视觉尺寸不变），`pointer:coarse` 与 720px 以下窄屏均生效。
- 设置页导航右侧「?」帮助图标被 flex 压成 8px 宽，改为不可收缩并补最小宽高。
- 概览页日志流 SSE 在离开页面时主动关闭，不再把长连接挂到导航后才被取消。

### 加固
- insight 的流量聚合 memo 增加 64 条兜底上限，防止未来改动导致无界增长。

## v0.29.139

- 修复：/api/import 回灌脱敏导出时会把 `settings.alerts.hookToken` 抹成空并重新生成，
  导致 alertmanager.yml 里写死的 ?token= 立刻失效，Prometheus 告警静默 403 推不进面板。
  保护段补上该字段，并加一条回归护栏断言（导入前后令牌必须一致）。
- 修复：告警回调令牌的提示文案原来写的是 `headers: {'x-cfp-token': 令牌}`，
  而 Alertmanager 的 http_config 不支持自定义 headers —— 改成 `?token=` 查询参数写法（文档 + 接口 hint）。
- 安全：Caddy access 日志的查询串凭据脱敏（filter + regexp encoder），
  并清掉历史日志里的明文令牌（access.log 549 条 + 两个归档 459 条）。
- 隧道 `protocol` 改为 http2，修掉 QUIC 拨号失败导致的连接器反复重连。

## v0.29.138

## 0.29.138

### 安全：访问日志里的凭据脱敏
- Caddy 的 access 日志改用 filter encoder，在**写盘那一刻**把 `request>uri` 里的
  `token=` / `key=` / `secret=` / `password=` / `sig=` / `api_key=` 抹成 `***`。
- 起因：alertmanager 的 webhook 地址是 `/api/alerts/hook?token=…`，按 5 分钟一轮的告警评估，
  一天能写几百条明文 token（审计实测 549 条）；而 access.log 可以从面板直接下载走，
  等于凭据跟着日志外泄。
- 语法以 `caddy adapt` 的输出为准（`filter: 'regexp'` + `regexp` + `value`），
  并已在一次性 2.11.9 容器里验证 `POST /load` 通过后再上线。

### 测试：API 回归不再默认打生产
- `test/api.test.mjs` 的 `CADDY_EDGE` 默认值从 `http://127.0.0.1:8080` 改为**空**。
  本机 8080 通常就是生产 Caddy，默认指过去等于让回归直接写线上规则
  （2026-12-05 就被「新增路径规则」那条用例覆盖过生产规则表）。
- 现在不显式给 `CADDY_EDGE` 就整段 SKIP 并打印提示，想测边缘得自己指过去。

### 运维：两条隧道改用 http2
- `dem---隧道` 与 `panel---隧道` 的 `protocol` 由 `auto` 改成 `http2`。
- 起因：Cloudflare 的 precheck 明确报 `Allow outbound QUIC traffic on port 7844 or use HTTP2`
  且 region2 的 QUIC 连通性 FAIL，cloudflared 却仍在 quic 上反复重连
  （日志连续 `Failed to dial a quic connection`），期间公网出现 530/超时。
- 改后两条隧道各 4 条连接全部 `Registered tunnel connection`，公网恢复正常。

## v0.29.137

## 0.29.137

- 修：在「panel隧道」上点「保存并重启」后页面报 `HTTP 502`。操作其实已经成功——重启把承载当前页面那条入口连接一起掐断了。现在先回包再重启，页面提示「约 3 秒后自动重连」。
- 修：停止当前入口隧道时明确警告这个地址将打不开，并提示用局域网地址（`http://本机IP:8090`）恢复。
- 修：重启/启动的返回带 `restarting` 标记，前端不再把进行中的状态显示成旧值。
- 内部：`src/routes/tunnels.js` 新增 `isSelfEntry()`；四条写路径统一「先响应、后动手」。

## v0.29.136

## 域名映射页

- 卡片里那个「作用域」下拉删掉了 —— 列表已经按出口分组，再在卡片里放一个下拉是同一件事说两遍，改一下还会当场跳组。改成只读显示「所属出口」，换出口统一走行尾「操作 ⋯ → 换出口 ⋯」（单条也能换，不必先勾选）。
- 去掉卡片左边的序号。它用的是原始数组下标，分组之后显示成 `2 5 6 / 1 3 / 无`，没有任何含义。
- 域名提到备注名前面并加重：以前最宽的一格是备注名输入框，真正的主键域名挤在一个 11px 的小灰框里。
- 内部域名规则（`127.0.0.1` 那种）不再隐藏勾选框和序号 —— 以前用 `display:none` 隐藏，整行左移，和上面几组对不齐，看着像禁用态。现在改成占位隐藏，右侧「打开 ↗」缺失时也补占位。
- 按钮「保存规则」改叫「保存映射」，和页面标题对上；「更多 ▾」补了说明它展开什么。

## 概览页

- **「请求总数」和「流量趋势」的数字不再打架**：卡片以前取的是 `/api/access` 的最近 200 条日志行数（显示 200），图表是 12 小时合计（1378），两个数字并排放着谁也说不清。现在卡片改用同一个接口、同一个窗口（近 12 小时），小字显示错误次数与占比。
- **最近日志不再把正常断开标红**：`stream lid closed by remote with error code 0` 是 WebSocket/SSE 正常关闭（code 0），之前被 ERROR 正则抓去标红，6 行日志里 4 行都是它，真正的错误反而淹掉了。
- 隧道出口列表的「命名」标签只在命名/快速混着时才显示 —— 全是命名隧道时每行重复一遍，零信息量。
- 「出口在线历史」在全程满员时不再画一块纯色面积图（折线贴顶、涂满，占一整格没信息），改成一行「全程在线 N/N · 近 X 小时零掉线」。
- Grafana 卡片未滚动时骨架高度从设置的面板高度压到 150px，真加载时恢复原高，避免首页挂一块 250px 的空白。
- 页尾那行帮助文本缩成小字。

四套回归：DOM 266/266、API 472/472（跳 13 条无 Caddy 边缘）、静态检查全绿。

## v0.29.135

## 域名映射按出口分组

- 列表按出口分组：组头一行写「隧道名 + 条数 + 运行状态」，组内是它管的域名；顺序跟「隧道出口」页一致
- 卡片内部不再重复画出口标签（组头已经说明了），省下来的宽度给域名和上游，卡片整齐一截
- 认不出出口的（本机回环那条）统一进最后一组「未绑定隧道」，组头注明「按域名直接匹配，从任一出口进来的请求都生效」
- 新增 `tunnels.refreshIngressHosts()`：每 5 分钟把每条命名隧道 ingress 里的全量 hostname 同步进 state。归属由 **DNS 的 CNAME 指向**判定 —— 同一个 hostname 可能同时躺在两条隧道的 ingress 里（历史遗留的冗余条目），只看 ingress 分不清谁真正负责
- 结果：`grafana.jianghugs.shop` 正确归到「panel隧道」，而 demo 隧道里那条冗余的 grafana 记录被 DNS 判定排除，不再误导
- 模拟匹配里「未绑定」的路径类规则仍按原逻辑匹配；本版只改归属展示，不改路由行为

## v0.29.134

## 域名映射页再收一层

- 去掉顶部「作用域切换」下拉：不再按出口过滤，所有域名映射平铺一列（以前 dsm 这类绑了出口的规则要切下拉才看得见）
- 「全局 / 专属」标签换成出口名：优先显示规则绑定的隧道，没绑就按公网域名反查是哪条隧道的入口（比如 demo → workbuddy 反代公网）
- 模拟匹配只留「域名 + 方法」两个框：规则路径现在恒为 `/`，路径框填什么都没区别

## v0.29.133

## 规则页改成「域名映射」

- 页面标题改为「域名映射」，列表改「域名列表」，副标题写明「一行 = 一个域名指向一个服务」
- 撤掉「＋ 添加规则」和模板下拉：现在建一条域名只该走「＋ 添加域名」，手建会得到没有 DNS 记录、打不开的配置
- 撤掉拖动排序和 ↑↓ 按钮：规则按域名精确匹配，顺序不再影响路由
- 每条卡片头部加「打开 ↗」，实际地址一眼可见即点
- 本机回环那条（Prometheus 抓 /metrics）收成「内部」小字条，不再占一整张卡

## v0.29.132

- 规则页重排：「＋ 添加域名」成为主入口，弹窗一次填完（子域名 + 上游 + 隧道 + 自签证书），回车即建
- 一键加域名：面板自动完成建 DNS CNAME → 加隧道 ingress → 建代理规则 → 推 Caddy，三步幂等、失败自动回滚 DNS
- 删除「路径前缀」输入：规则固定 path=/，避免「按路径分服务」被域名规则吞掉的坑（新路径规则不再默认生成）
- 存量路径规则已在生产清理（4 条 → 0 条），prometheus 抓取与面板入口不受影响
- 新增 /api/domains/zone、/api/domains/quick、/api/domains/remove 三个端点；operator 可用
- 测试：DOM 260 条、API 472 条（新增 6 条）；WS 自测在没有 /term 规则时正确跳过

## v0.29.131

## 规则新增「跳过上游证书校验」

**问题**：指向群晖 DSM 这类自签 HTTPS 上游的规则一律 502 —— Caddy 侧 `transport.tls = {}` 走系统根证书校验，而上游证书是自签的（`CN=synology` / `issuer=Synology Inc. CA`），握手直接失败。

**改动**：规则高级区新增勾选项「上游是自签证书（跳过证书校验）」，勾上后该条规则的 `reverse_proxy.transport.tls` 写成 `{"insecure_skip_verify": true}`；不勾仍是 `{}`（继续强制校验）。字段名 `insecureSkipVerify`，已进 `validateRoutes` 白名单与「配置即代码」字段表。

**边界**：只对单条规则生效，不做全局开关；非 https 上游无影响。

**验证**：临时实例 + 一次性 Caddy 实测 —— 勾了的规则下发为 `tls={"insecure_skip_verify": true}`，没勾的（`/mm`）仍为 `tls={}`；DOM 258/258、API 468/469（唯一失败是经生产 Caddy 的 WS 用例，与本次无关）。

## v0.29.130

- fix(state)：`saveState` 与首次创建路径的临时文件名都带上 pid，两个进程共用 data 目录同时保存时不会再往同一个 `.tmp` 交错写、被 rename 成半份 JSON

## v0.29.129

### access 日志保留从 ~8 天延长到 ~60 天

单个文件 `roll_size_mb` 50MB → 100MB、`roll_keep` 仍是 3 个旧档 → 上限 400MB。

按现在 4~5 MB/天的写入量，能回溯 **60 天以上**；流量高峰 15 MB/天时也有 26 天。磁盘当前用 11%，这 400MB 上限只占 0.08%。

顺带记一条结论：Caddy 2.11.9 的 file writer **只认 `roll_size_mb` / `roll_keep`**，不认 `roll_keep_for`（一次性实例实测 `unknown field "roll_keep_for"` 后进程直接退出），所以「按时间保留」这条路走不通，只能靠大小乘份数估算。

## v0.29.128

### 设置页拆分 + 一个静默失效的真 bug + 对比度达标

**设置页从 68.3 KB 单文件拆成三个**（函数 43 个一个没丢）：
- `settings.js` 683 行：站点/维护/安全/通知通道/Grafana/系统信息/卡片搜索/分区切换
- `settings-security.js` 302 行：二次验证 TOTP、用户与权限、面板登录、API 令牌
- `settings-ops.js` 418 行：域名到期表、配置即代码、版本回滚、首次配置向导、异地备份

三个脚本通过 `paths.js` 的 `extra` 挂载（和总览页挂 `tunnels.js` 同一个机制）。

**修掉一个一直静默失效的 bug**：`const tp = (S.settings && S.settings.totp) || {}` —— `S` 从未定义，ReferenceError 被末尾的 `.catch(() => {})` 吃掉，于是紧随其后的三行（TOTP 卡片显示切换、恢复码计数、`loadUsers()`）**从未执行**。表现是打开「用户与权限」分区表格一片空白、TOTP 若已开启会同时显示两块。现在用户表正常渲染（admin + duty + reader 三行）。

**对比度达 WCAG AA**：`--dim-2`（时间戳/更弱文字）浅色 `#77828f` → `#657079`（panel2 上 3.57 → 4.63）、深色 `#6b7684` → `#828d9c`（3.64 → 4.8）。首页对比度违规从 81 处降到 1 处 —— 剩下那 1 处是 logo 的渐变背景（白字 on 蓝紫渐变），属检测器取不到渐变背景的假阳性。

回归：DOM 258/258、API 469/469（临时，跳过 12）、`tools/check.sh` 全绿、真机 puppeteer 六页零 console 错误。

## v0.29.126

### 修
- 本地构建的镜像混进 26MB 监控运行数据：`Dockerfile` 是 `COPY tools ./tools`，而 `.dockerignore` 只排了 4 项，于是 `tools/monitoring/{grafana-data,prometheus-data,alertmanager-data}`（运行数据）被打进镜像 —— 里面 `grafana.db` 含 admin 口令 hash 与盐、`prometheus-data` 是全部指标历史。
- `.gitignore` 早已排除这三个目录、CI 产物也干净（checkout 后没有它们），所以公开镜像没漏过；但 `release.sh --push-hub` 推的是**本地构建产物**，是一条随时可能把口令 hash 推到公开 Docker Hub 的路。现在 `.dockerignore` 补 4 行堵住，镜像内 `/app/tools` 26M → 260K。

### 加
- `tools/check-image.sh`：发布镜像的第二道锁 —— 不许出现监控运行数据、不许出现 `*.db`/`*.sqlite`、体积不得超过 520MB。`release.sh` 构建后立即调用，不通过就中止升级与 Docker Hub 推送。

### 运维
- Grafana admin 口令已重置（旧 hash 曾随本地镜像落盘），匿名看板访问不受影响。

## v0.29.125

## 修好了什么
- **state.json 损坏会自动从备份救回来**：原来只要 `state.json` 读不出来或用 `JSON.parse` 解析失败，面板就静默用默认配置启动 —— 表现为「面板能打开，但规则、出口、用户全没了」，而且体检还是绿的。现在会做三件事：
  1. 把坏文件改名成 `state.json.corrupt-<时间戳>` 留着取证（不再直接丢弃）；
  2. 从 `data/backups/` 里由新到旧逐份校验，优先挑一份「规则或出口非空」的写回 `state.json`（备份也可能是坏的，所以每份都要 parse 过才敢用）；
  3. 把「本次是从备份恢复的」写进日志、审计记录和通知（事件 `stateRecover`），并在概览页顶部显示一条红色提示条，写清用的是哪份备份、恢复了多少条规则/出口、坏文件叫什么名字。
- **体检的「状态文件」项不再只看文件存在**：现在会真的 `JSON.parse` 一遍（内容坏了立刻 FAIL，而不是带着默认配置假装正常），并显示最近一份备份有多新（超过 7 天算提醒）。

## 说明
- 首次启动（文件本来就不存在）不会去动备份，行为不变。
- 备份里如果全是坏文件，仍然回落到默认配置，但日志会明确写「备份里也没有可用配置」。

## v0.29.124

英文界面补齐（第二批：日志与分片句）

- 首页「最近日志」卡里最常见的几类日志补形状匹配：下发 N 条规则到 Caddy、登录成功/失败
  （含只读账号与剩余次数）、通知已发送、缓存预热结果。
- 修掉上版遗留的一处重复正则（`已下发 N 条代理规则`）。

实测：`/` 中文片段 36 → 33；其余页面不变。剩余未翻的主要是日志与用户数据
（规则名、隧道名、账号名），属数据而非界面文案。

## v0.29.123

英文界面补齐（残留中文 由 500+ 降到 100 出头）

- 属性翻译扩展到 `[data-label]`：手机端表格堆叠成卡片后，列名由 CSS 的 `attr(data-label)`
  渲染，之前完全不翻（/observe 一页就漏 9 列）。
- 图表卡片的 aria-label 与 chart-note 长句补 28 条形状匹配（合计/峰值/最窄时段/未命中/
  上次体检结果/下钻提示…）。
- 图表底部 `.chart-sum` 是「合计 <b>1094</b> 次」这种分片结构，整句永远命中不了 ——
  按文本节点补 15 个短词条目（合计/峰值/次/区间最低/次改动/错误/失败/当前/在线…）。
- 审计动作名（后端 actionOf/auditRecord 生成的中文）改为渲染时过 `t()`，并补 60 条字典
  （登录/改规则/建出口/删分享/DNS/云隧道/令牌/二次验证…）。
- 体检历史柱状条的 title（「12-03 02:25 · 16/16 通过」）、出口启动失败提示、
  「面板自检 N 项失败」等数据拼装句补 8 条形状匹配。
- 设置页补齐占位符与列名（密钥/至少 6 位/字母数字规则/TOTP 二维码…）。

实测（生产同源数据）：`/` 93→36、`/observe` 121→38、`/monitor` 272→81、`/rules` 19→17、
`/tools` 4→2。剩余绝大多数是用户数据（规则名、隧道名、审计日志行），不属界面文案。

回归：DOM 258/258、API 467/467（跳过 12 条经真实 Caddy 的用例）、i18n 自检 0 未收录。

## v0.29.122

### 修复
- **回环预热不再写坏概览页的预热状态**：`/api/cf/cache/warm` 在无 Host、回落到 `https://127.0.0.1:端口` 时，过去会把 `code/ok/badCount/hit/paths` 整体覆盖成「当前版本 + 0 成功 + 18 失败」。于是概览页常驻红条「上次预热 18 个全都没成功」，而 leader 的自愈预热看到 `code === 当前版本` 又认为不必预热 → 红条永久挂着，只能人手工点一次才消。现在回环预热只写一个 `loopbackAt` 时间戳，判据字段一个都不动。

### 改进
- 窄屏（≤720px）与触屏设备上，`.sm` 小按钮高度从 28px 抬到 32px，原生的「操作 ⋯」菜单按钮同步抬高，勾选框放大到 20px；桌面端保持 28px 紧凑不变。

## v0.29.121

## v0.29.121

### 只读账号也能「看」了

`/api/match`（模拟匹配）、`/api/rules/test`（上游连通）、`/api/ws-test`（WS 自检）三个接口都是 POST，但一个字节都不写——只读本地配置、或打**已配置**的上游。之前 `perm.js` 在 `pointOf()` 之前直接把 viewer 一刀切掉，导致只读账号做不了任何诊断。

- `src/core/perm.js` 新增 `RO_SAFE` 白名单，在 viewer 判定之前放行这三个路径。
- **故意不含 `/api/curl`**：它能朝任意 URL 发请求，等于给只读账号一个内网探测跳板。
- 写操作、`/api/curl`、其余非 GET 一律保持 `403 readonly` 不变。

### 测试

- 新增 4 条断言：只读账号可用模拟匹配 / 上游连通 / WS 自检，且 `/api/curl` 仍 403。
- 临时实例 466/466（跳过 12 条）、DOM 258/258、`tools/check.sh` 全绿。

## v0.29.120

## 这次改了什么

### 1. `/metrics` 终于有延迟数据了
原来只有 `cf_panel_requests_total` 计数，接口变慢只能人工 `curl -w` 一次次量。现在按接口记耗时直方图：

```
cf_api_ms_bucket{method="GET",path="/api/state",le="250"} 1
cf_api_ms_sum{...} / cf_api_ms_count{...}
```

只记 `/api/*`（页面和静态资源没意义），长 id 段归一化成 `:id` 防止标签爆炸，探针端点不进统计。
配套 Grafana 加了一张 **API 延迟 P95（按接口）** 图。

### 2. 三条「坏了没人知道」的看门狗
| 指标 | 为什么要有 |
| --- | --- |
| `cf_hitstats_last_tick_seconds` | 小时聚合停了，3 天以上的流量/命中图会**静默变空**（看着像没流量） |
| `cf_cert_days_left` / `cf_domain_days_left` | 证书到期原来只发通知、Prometheus 里看不到 |
| `cf_remote_backup_*` | 异地备份失败只躺在通知记录里 |

新增 4 条告警：`HitstatsStalled`、`CertExpiringSoon`（<7 天 critical）、`DomainExpiringSoon`（<14 天）、`RemoteBackupStale`（>48h）。都只对 leader 生效。

### 3. Caddy 补了两个超时
`read_timeout: 30s` + `idle_timeout: 120s`（**不是** Caddyfile 那个 `timeouts` 子块，扁平字段）。
不设 `write_timeout` —— 写超时会掐断 `/api/logs/stream` 的 SSE，实测 12 秒 83 行无中断。

### 4. 清掉 CSP 里的内网 IP
`frame-src` 原来会把 `settings.grafana.lanUrl` 一起放行，可是 Grafana 自 v0.29.119 起只绑 `127.0.0.1` 了 —— 那个内网地址既嵌不进来、也不该出现在响应头里。代码不再放行，生产 state 里的 `lanUrl` 也已清空。

## 验证

- `tools/check.sh` 全绿（含告警两份一致、ESLint、6 条单测）
- DOM **258/258**、临时实例 API **462/462（跳过 12）**
- 一次性 Caddy 实测：`caddy run` 起得来、`/config/` 读回的 `read_timeout`/`idle_timeout` 正确、404 兜底正常、SSE 12 秒 83 行不断
- Grafana dashboard 22 → **25** 个 panel

## v0.29.119

## Grafana 也收到回环 + 体检不再误报它

- `tools/monitoring/docker-compose.yml`：`GF_SERVER_HTTP_ADDR` 从 `0.0.0.0` 改成 `127.0.0.1`，`GF_SERVER_ROOT_URL` / `GF_SERVER_DOMAIN` 改成公网域名 `grafana.jianghugs.shop`。3000 端口从局域网消失 —— v0.29.118 面板绑回环后，局域网已经打不开面板，那条 `lanUrl` 分支本来就是死的，收掉没有任何功能损失。公网访问仍走 `grafana.jianghugs.shop`（Caddy 反代 + 面板口令）。
- 体检的 Grafana 项改成「本机回环 → lanUrl → url」依次探活。之前只探 `lanUrl`（`http://192.168.0.59:3000`），Grafana 绑回环后它会直接 `fetch failed`，把体检刷成一条假 warn。Grafana 换到别的机器部署时回环探不通还会自然回落。

## v0.29.118

