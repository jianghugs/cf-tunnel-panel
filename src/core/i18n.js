'use strict';
/**
 * 界面语言（中 / 英）
 *
 * 做法：字典是「中文原文 → 英文」，运行时按**精确文本**替换。
 * 好处是不用给几百个标签加 data-i18n，页面里写什么中文就翻什么；
 * 翻译不到的地方原样保留中文（宁可留白，也不要机器翻译乱来）。
 * 语言存在 cookie cfp_lang，服务端据此决定 <html lang> 与导航文案。
 */

const COOKIE = 'cfp_lang';
const LANGS = ['zh', 'en'];

const EN = {
  // 导航与外壳
  '总览': 'Overview',
  '概览': 'Overview',
  '隧道出口': 'Tunnels',
  '代理规则': 'Routes',
  '工具箱': 'Toolbox',
  '观测': 'Observability',
  '设置': 'Settings',
  '跳到主内容': 'Skip to content',
  '检测中…': 'Checking…',
  '旧版': 'Legacy',
  '退出': 'Sign out',
  '切换深色 / 浅色': 'Toggle dark / light',
  '打开命令面板': 'Open command palette',
  '退出登录': 'Sign out',
  '切换语言': 'Switch language',
  '登录': 'Sign in',
  '登录面板': 'Sign in to panel',
  '登录中…': 'Signing in…',
  '用户名': 'Username',
  '密码': 'Password',
  '用户名或密码不对': 'Wrong username or password',

  // 通用按钮/词
  '刷新': 'Refresh',
  '保存': 'Save',
  '保存设置': 'Save settings',
  '保存规则': 'Save routes',
  '取消': 'Cancel',
  '复制': 'Copy',
  '下载': 'Download',
  '删除': 'Remove',
  '添加': 'Add',
  '创建': 'Create',
  '创建并启动': 'Create & start',
  '启动': 'Start',
  '停止': 'Stop',
  '重启': 'Restart',
  '退出登录 ': 'Sign out ',
  '新建出口': 'New tunnel',
  '＋ 新建出口': '+ New tunnel',
  '全部启动': 'Start all',
  '全部停止': 'Stop all',
  '＋ 添加规则': '+ Add route',
  '从模板添加…': 'Add from template…',
  '粘贴导入': 'Paste & import',
  '导入到当前作用域': 'Import into this scope',
  '看命中哪条': 'Which rule matches?',
  '路径': 'Path',
  '上游': 'Upstream',
  '方法': 'Method',
  '备注名': 'Label',
  '域名（可留空）': 'Hostname (optional)',
  'Host / 域名': 'Host / hostname',
  '规则列表': 'Routes',
  '名字': 'Name',
  '模式': 'Mode',
  '上游地址': 'Upstream URL',
  '公网域名': 'Public hostname',
  '快速隧道（临时域名）': 'Quick tunnel (temp domain)',
  '命名隧道（自己的域名）': 'Named tunnel (own domain)',

  // 概览
  '流量趋势': 'Traffic',
  '出口在线历史': 'Tunnel uptime',
  '变更趋势': 'Changes',
  '最近日志': 'Recent logs',
  '快捷动作': 'Quick actions',
  '最近 6 小时': 'Last 6 h',
  '最近 12 小时': 'Last 12 h',
  '最近 24 小时': 'Last 24 h',

  // 观测
  '访问统计': 'Access log',
  '审计日志': 'Audit log',
  '面板日志': 'Panel log',
  '自动刷新': 'Auto refresh',
  '全部状态': 'All statuses',
  '只看 2xx': 'Only 2xx',
  '只看 3xx': 'Only 3xx',
  '只看 4xx': 'Only 4xx',
  '只看 5xx': 'Only 5xx',
  '只看错误（4xx + 5xx）': 'Only errors (4xx + 5xx)',
  '只看错误': 'Only errors',
  '全部时间': 'All time',
  '最近 5 分钟': 'Last 5 min',
  '最近 1 小时': 'Last hour',
  '暂停': 'Pause',
  '继续': 'Resume',

  // 工具箱
  '本机 Docker 容器': 'Local Docker containers',
  '一次性分享链接': 'One-off share links',
  '生成链接': 'Create link',
  '有效分钟': 'Valid minutes',
  '链路自测': 'Chain self-test',
  '发请求': 'Send request',
  '测试 WebSocket 升级': 'Test WebSocket upgrade',
  '测速': 'Benchmark',
  '一键测速': 'Run benchmark',
  '下载大小': 'Size',
  '生成的 Caddy 配置': 'Generated Caddy config',
  '生成并查看': 'Generate & view',
  'Cloudflare API（可选）': 'Cloudflare API (optional)',
  '验证 Token / 拉账号与域名': 'Verify token / fetch account & zones',
  '保存 API 配置': 'Save API config',
  '刷新云端隧道': 'Refresh cloud tunnels',
  '新建隧道': 'Create tunnel',
  '隧道名字': 'Tunnel name',
  '绑定的域名（可留空）': 'Hostname (optional)',
  '顺带建 CNAME': 'Also create CNAME',
  '顺带在本机加一条出口': 'Also add a local exit',
  '指向哪条隧道': 'Point to tunnel',
  '最近创建的那条': 'Most recently created',
  '按域名查记录': 'Look up by hostname',

  // 设置
  '站点': 'Site',
  '面板标题': 'Panel title',
  'Caddy 监听地址': 'Caddy listen address',
  '未命中规则的 404 文案': '404 body for unmatched paths',
  '维护模式': 'Maintenance mode',
  '开启维护模式': 'Enable maintenance mode',
  '维护提示文案': 'Maintenance message',
  '安全': 'Security',
  '全局 IP 黑名单（逗号分隔，支持 CIDR）': 'Global IP blocklist (comma separated, CIDR ok)',
  '开启限流': 'Enable rate limiting',
  '每秒请求数': 'Requests per second',
  '突发上限': 'Burst',
  '掉线通知': 'Notifications',
  'Webhook 地址': 'Webhook URL',
  '格式': 'Format',
  '通用 JSON': 'Generic JSON',
  '相同事件冷却（秒）': 'Cooldown per event (sec)',
  '静默时段': 'Quiet hours',
  '出口掉线': 'Tunnel down',
  '快速隧道换域名': 'Quick tunnel URL changed',
  'Caddy 下发失败': 'Caddy push failed',
  '发测试通知': 'Send test',
  '清空地址': 'Clear URL',
  '面板登录': 'Panel sign-in',
  '用户名（留空 = 关闭鉴权）': 'Username (empty = auth off)',
  '更新登录方式': 'Update sign-in',
  '登录会话': 'Sessions',
  '踢掉其它设备': 'Sign out other devices',
  '账号': 'Account',
  '角色': 'Role',
  '来源 IP': 'Source IP',
  '设备': 'Device',
  '登录时间': 'Signed in',
  '最后活动': 'Last active',
  '只读账号': 'Read-only account',
  '只读用户名（留空 = 关闭）': 'Read-only user (empty = off)',
  '只读密码': 'Read-only password',
  '保存只读账号': 'Save read-only account',
  '通知发送记录': 'Notification history',
  '备份与回滚': 'Backups & rollback',
  '导入 / 导出': 'Import / export',
  '导出（脱敏）': 'Export (redacted)',
  '导出（含 token）': 'Export (with tokens)',
  '导入 JSON': 'Import JSON',
  '关于': 'About',
  '刷新系统信息': 'Refresh system info',

  // 状态词
  '运行中': 'Running',
  '已停止': 'Stopped',
  '启动中…': 'Starting…',
  '停止中…': 'Stopping…',
  '异常': 'Error',
  '全局': 'Global',
  '专属': 'Scoped',
  '管理员': 'Admin',
  '只读': 'Read-only',
  '当前': 'Current',
};


// 页面正文（说明文案、提示、卡片副标题）—— 逐条人工翻译，不机翻
// v0.13.3 新增（资源指纹即时生效 / 缓存预热 / 通知模板）
const EN_V0133 = {
  '自定义标题（可选）': 'Custom title (optional)',
  '自定义正文（可选）': 'Custom body (optional)',
  '占位符：{event} {title} {text} {host} {time} {running} {total}': 'Placeholders: {event} {title} {text} {host} {time} {running} {total}',
  '留空用默认：{event} · {host}': 'Leave empty for default: {event} · {host}',
  '留空用默认；不含 {text} 时原正文会自动附在后面': 'Leave empty for default; if {text} is absent the original body is appended',
  '例：{time}｜{host}｜在线 {running}/{total}': 'e.g. {time} | {host} | online {running}/{total}',
  '预热缓存': 'Warm cache',
  '预热中…（会从公网把关键资源拉一遍）': 'Warming… (pulls key assets through the edge)',
};
Object.assign(EN, EN_V0133);

// v0.13.4 新增（按规则流量 / 预热提醒）
const EN_V0134 = {
  '按规则看流量': 'Traffic by rule',
  '哪条规则（哪个服务）在吃流量，最多显示 4 条': 'Which rule (which service) is consuming traffic — top 4',
  '按规则流量的时间范围': 'Traffic-by-rule range',
  '还没有可归属的访问记录（access log 为空，或规则都没命中）': 'No attributable requests yet (access log empty or no rule matched)',
  '还没有预过热：点': 'Not warmed yet: open',
  '把关键资源在边缘拉一遍，首个访客就不用等冷启动。': 'to pull key assets to the edge so the first visitor skips the cold start.',
};
Object.assign(EN, EN_V0134);

// v0.13.5 新增（按规则流量可点击）
const EN_V0135 = {
  '跳到规则页定位这条规则': 'Jump to this rule on the rules page',
  '这条规则已经不在了（可能刚被删掉）': 'That rule is gone (it may have just been deleted)',
};
Object.assign(EN, EN_V0135);

// v0.13.7 新增（可疑访问）
const EN_V0137 = {
  '可疑访问（401 / 403）': 'Suspicious requests (401 / 403)',
  '统计窗口': 'Window',
  '最近 6 小时': 'Last 6 h',
  '最近 24 小时': 'Last 24 h',
  '最近 3 天': 'Last 3 days',
  '最近 7 天': 'Last 7 days',
  '被拒次数': 'Rejected',
  '主要来源': 'Top sources',
  '来源 IP': 'Source IP',
  '打的规则': 'Rules hit',
  '有 IP 在扫受保护服务': 'An IP is probing protected services',
  '这个窗口内没有被拒的请求（世界很安静）': 'Nothing was rejected in this window (all quiet)',
  '没有命中规则的拒绝': 'Rejections that matched no rule',
  '公网上的服务（尤其是': 'Public services (especially ',
};
Object.assign(EN, EN_V0137);

// v0.13.8 新增（登录页脚本外置后出现的文案）
const EN_V0138 = {
  '登录中…': 'Signing in…',
  '网络错误：': 'Network error: ',
  '登录失败': 'Sign-in failed',
  '下一步': 'Next',
};
Object.assign(EN, EN_V0138);

// v0.13.9 新增（图表刻度与空态）
const EN_V0139 = {
  '还在采样中（每分钟一个点），几分钟后这里就有曲线了': 'Still sampling (one point per minute) — the curve shows up in a couple of minutes',
  '刚开始采样（1 个点），再等 1~2 分钟就出曲线': 'Just started sampling (1 point) — the curve needs one or two more minutes',
  '每分钟采一个点，曲线需要至少两个点才能画出来': 'One point per minute; a curve needs at least two points',
  '还没有流量数据（有访问后这里会自动出现）': 'No traffic yet (this fills in once requests arrive)',
};
Object.assign(EN, EN_V0139);

// v0.14.0 新增
const EN_V0140 = {
  '出口恢复': 'Exit recovered',
  '最近 1 小时': 'Last hour',
  '最近 6 小时': 'Last 6 h',
  '最近 24 小时': 'Last 24 h',
  '命中统计时间窗': 'Hit-count window',
  '规则卡上的命中/错误/p95 按这个时间窗统计': 'Hit / error / p95 on rule cards use this window',
  '来源 IP…': 'Source IP…',
  '按来源 IP 筛选': 'Filter by source IP',
  '导出 CSV': 'Export CSV',
  '只看这个 IP': 'Only this IP',
};
Object.assign(EN, EN_V0140);

// v0.14.2：页面与 JS 动态渲染里的静态文案（250 条）
const EN_V0142 = {
  '(没命中规则)': '(no rule matched)',
  '/foo 或 /files/*': '/foo or /files/*',
  'Adminer 数据库面板': 'Adminer (database UI)',
  'Adminer 数据库面板、演示服务（whoami）、面板（panel.jianghugs.shop）、(没命中规则)、ttyd 网页终端': 'Adminer (database UI), demo (whoami), panel (panel.jianghugs.shop), (no rule matched), ttyd terminal',
  'Caddy 分流': 'Caddy dispatch',
  'Caddy 访问日志': 'Caddy access log',
  'Cloudflare 隧道面板': 'Cloudflare Tunnel Panel',
  'DSH / 任意 Web 后台': 'DSH / any web backend',
  'IP 黑名单最先匹配；限流需要自定义 Caddy 镜像': 'Blocklist is matched first; rate limiting needs a custom Caddy build',
  'MinIO 控制台': 'MinIO console',
  'Node / 平台': 'Node / platform',
  'Prometheus 指标': 'Prometheus metrics',
  'Retry-After（秒）': 'Retry-After (seconds)',
  'SEC 开头的密钥，留空不改': 'Secret starting with SEC; leave blank to keep',
  'Token 权限只要': "The token only needs",
  'Tunnel Token （已保存，留空不改）': 'Tunnel token (saved — leave blank to keep)',
  'admin（口令错误）': 'admin (wrong password)',
  'cloudflared access ssh --hostname 域名': 'cloudflared access ssh --hostname <domain>',
  'metrics 端口': 'metrics port',
  'qa-oper（口令错误）': 'qa-oper (wrong password)',
  'qa-oper（运维）': 'qa-oper (operator)',
  'ttyd 网页终端': 'ttyd web terminal',
  '。指向': '. Point it at',
  '。要让 Cloudflare 真缓存，还需要一条 Cache Rule （需 Token 带': ". For Cloudflare to actually cache these, add a Cache Rule (needs a token with",
  '」决定。 快速隧道重启会换新域名，命名隧道域名固定。': "”. Quick tunnels get a new domain on restart; named tunnels keep theirs.",
  '一次性分享': 'One-off share',
  '查看最近过期的分享': 'Show recently expired shares',
  '最近 24 小时没有被访问过的过期分享。': 'No expired shares were visited in the last 24 h.',
  '最近 24 小时，最多 12 条；token 只显示前 8 位。': 'Last 24 h, up to 12 rows; token shows the first 8 chars.',
  '（已过期）': ' (expired)',
  '上游服务': 'Upstream',
  '上移': 'Move up',
  '下移': 'Move down',
  '不改配置，先看一条请求会被哪条规则接住': 'No config change — just see which rule would catch a request',
  '两项就够；再加上': "permissions; add",
  '为什么存了这一份': 'Why this snapshot',
  '主上游挂了自动切这里': 'Used automatically when the primary upstream is down',
  '主机': 'Host',
  '主隧道出口': 'Main exit',
  '事件': 'Event',
  '二次验证（TOTP）': 'Two-factor (TOTP)',
  '二维码': 'QR code',
  '从哪': 'From',
  '会绕开 Caddy，规则和认证全部失效，只建议给面板自己用。': 'bypasses Caddy — rules and auth stop working; only use it for the panel itself.',
  '会话': 'Sessions',
  '作用域': 'Scope',
  '例如：家里 NAS': 'e.g. home NAS',
  '侧边导航': 'Side navigation',
  '保存并重启': 'Save and restart',
  '保存运维账号': 'Save operator account',
  '修改代理规则': 'Changed proxy rules',
  '做了什么': 'Action',
  '全在线': 'all online',
  '全局规则': 'Global rules',
  '全局规则：对所有出口生效': 'Global rules: apply to every exit',
  '全局（所有出口）': 'Global (all exits)',
  '公共主机名': 'Public hostname',
  '公共主机名增删': 'Public hostnames',
  '公共主机名（Public Hostname）只能在 Cloudflare 后台加': "A Public Hostname can only be added in the Cloudflare dashboard",
  '关闭': 'Dismiss',
  '关闭二次验证': 'Disable two-factor',
  '内存占用': 'Memory',
  '出口只负责把公网流量送进本机 Caddy（': "An exit only delivers public traffic into local Caddy (",
  '出口在线数历史': 'Exit uptime history',
  '出口掉线 / 换域名 / Caddy 下发失败时推一条': "Ping me when a tunnel dies, changes URL, or a Caddy push fails",
  '出口设置': 'Exit settings',
  '出口：主隧道出口': 'Exit: Main exit',
  '切换深色或浅色主题': 'Toggle dark / light theme',
  '删': 'Del',
  '到期自动从 Caddy 摘掉': "Removed from Caddy automatically when it expires",
  '加主机名（自动建 CNAME）': 'Add hostname (creates the CNAME)',
  '协议': 'Protocol',
  '原因': 'Reason',
  '双因子': '2FA',
  '变更趋势时间范围': 'Change-history range',
  '只做 TCP 转发，浏览器打不开，客户端用': 'TCP forwarding only — browsers cannot open it; clients use',
  '只影响面板与 Caddy 的对外行为': 'Only affects how the panel and Caddy behave externally',
  '启动后异常退出重连的次数': 'Reconnects after unexpected exits',
  '启用这条规则': 'Enable this rule',
  '命中': 'hits',
  '命中规则：面板（panel.jianghugs.shop）（点这里跳到规则）': 'Matched rule: panel (panel.jianghugs.shop) (click to jump to it)',
  '命令面板': 'Command palette',
  '命令面板搜索': 'Command palette search',
  '命令面板（Ctrl+K）': 'Command palette (Ctrl+K)',
  '命名': 'named',
  '命名隧道': 'named tunnel',
  '命名隧道必须有 Cloudflare 给的 token': 'A named tunnel needs the token from Cloudflare',
  '命名隧道要有公网域名才能被访问': 'A named tunnel needs a public hostname to be reachable',
  '和': 'and',
  '响应头（每行 Name: Value）': 'Response headers (one Name: Value per line)',
  '回滚到这份': 'Roll back to this',
  '域名': 'Domain',
  '基础认证密码': 'Basic-auth password',
  '基础认证用户名': 'Basic-auth username',
  '填了 API Token，就能在面板里建隧道、建/删 DNS，不用来回切后台': "With an API token you can create tunnels and DNS records from here instead of switching dashboards",
  '备份': 'Backups',
  '备份份数': 'Backups kept',
  '备注': 'Note',
  '备用上游': 'Backup upstream',
  '多次登录失败': 'Repeated login failures',
  '宝塔面板': 'aaPanel',
  '对比当前': 'Compare with current',
  '导入、回滚整份配置': 'Import or roll back the whole config',
  '导入导出': 'Import / export',
  '导出': 'Export',
  '导出这条规则': 'Export this rule',
  '已保存（留空不改）': 'saved (leave blank to keep)',
  '已开启': 'Enabled',
  '已运行': 'uptime',
  '已配置，留空不改': 'configured — leave blank to keep',
  '建 CNAME': 'Create CNAME',
  '开启 /assets 边缘缓存': 'Enable edge caching for /assets',
  '当前 token 属于隧道': 'This token belongs to tunnel',
  '当前验证码或恢复码': 'Current code or a recovery code',
  '当前验证码或旧恢复码': 'Current code or an old recovery code',
  '徽章': 'Badge',
  '快速隧道': 'quick tunnel',
  '快速隧道零配置；命名隧道要先在 Cloudflare 建隧道拿 token': "Quick tunnels need nothing; a named tunnel needs one created in Cloudflare first (then paste its token)",
  '手动输入密钥（扫码失败时用）': 'Enter the secret manually (if scanning fails)',
  '把这条移到最后': 'Move to the end',
  '指标': 'Metrics',
  '按状态码筛选': 'Filter by status',
  '按路径筛选': 'Filter by path',
  '搜人 / IP / 动作…': 'Search user / IP / action…',
  '搜名字 / 路径 / 上游 / 域名': 'Search name / path / upstream / domain',
  '搜索审计日志': 'Search audit log',
  '搜索设置项': 'Search settings',
  '搜索页面、出口、规则…（↑↓ 选择，回车打开，Esc 关闭）': 'Search pages, exits, rules… (↑↓ select, Enter open, Esc close)',
  '搜设置项…（例如 通知、TOTP、备份）': 'Search settings… (e.g. notify, TOTP, backup)',
  '收起': 'Collapse',
  '改了代理规则': 'Proxy rules changed',
  '改成别的端口后，隧道的上游也要一起改': "If you change this port, update each tunnel's upstream to match",
  '改隧道 / 规则 / 分享 / 维护模式': 'Tunnels / rules / shares / maintenance',
  '数据目录': 'Data dir',
  '整份配置搬家；导出默认不含 token 与密码': "Move the whole config; exports omit tokens and passwords by default",
  '方法限制': 'Method restriction',
  '日志关键字过滤': 'Log keyword filter',
  '日志级别': 'Log level',
  '时间': 'Time',
  '时间范围': 'Time range',
  '最后': 'Last',
  '请求总数': 'Total requests',
  '有一条': 'One',
  '有出口在线': 'exit(s) online',
  '有改动还没保存': 'Unsaved changes',
  '有未保存的改动': "Unsaved changes",
  '未保存': 'Unsaved',
  '末页 »': 'Last »',
  '本机容器、一次性分享、链路自测、Cloudflare API': "Local containers, one-off shares, chain self-test, Cloudflare API",
  '本次运行时长': 'This run',
  '来源 IP 白名单': 'Source IP allowlist',
  '查看缓存规则': 'Show cache rule',
  '标题': 'Title',
  '模拟匹配': "Match simulator",
  '正常': 'OK',
  '每小时面板被改动几次': "How many times the panel was changed per hour",
  '每条出口 = 一个独立的 cloudflared 进程，可以同时运行多条': "Each exit = its own cloudflared process; run as many as you like",
  '没有活动中的会话（可能是用 Basic 认证或脚本访问）': 'No active sessions (probably Basic auth or a script)',
  '注意：': 'Note:',
  '流量': 'Traffic',
  '流量趋势时间范围': 'Traffic-trend range',
  '测': 'Test',
  '测上游连通性': 'Probe upstream connectivity',
  '清理边缘缓存': 'Purge edge cache',
  '演示服务 whoami': 'demo service (whoami)',
  '演示服务（whoami）': 'demo (whoami)',
  '点「加规则」会把上游填好塞进规则列表，确认后再保存': "\"Add route\" pre-fills a route with this upstream — review it, then save",
  '点右上「验证」自动带出': 'Click "Verify" (top right) to fill it in',
  '状态': 'Status',
  '生成二维码': 'Show QR code',
  '生效规则': "Active routes",
  '留空 = 不修改': 'blank = keep unchanged',
  '留空 = 任意域名': 'blank = any domain',
  '留空不开启': 'leave blank to keep it off',
  '留空不用': 'leave blank for none',
  '留空按默认': 'blank = default',
  '登录会话换 IP': 'Login session changed IP',
  '直接打本机 Caddy，验证规则和认证是否生效': "Hits local Caddy directly to verify routes and auth",
  '看所有页面与状态': 'See all pages and status',
  '确认开启': 'Confirm and enable',
  '站点、维护、安全、通知、面板登录与备份': "Site, maintenance, security, notifications, sign-in and backups",
  '站点正在维护，请稍后再来。': 'This site is under maintenance — please come back later.',
  '结果': 'Result',
  '给「只想看看状态」的人：能看所有页面，改不了任何配置': "For people who only need to look: every page readable, nothing writable",
  '给谁看': 'Audience',
  '统计图表': 'Charts',
  '维护': 'Maintenance',
  '维护模式 / 备份': "Maintenance / backups",
  '网页终端 ttyd': 'ttyd web terminal',
  '耗时': "Time",
  '能力': 'Capability',
  '能改隧道和规则，但碰不到凭证类设置': 'Can change tunnels and rules, but not credential settings',
  '要清理的 URL（逗号分隔，留空 = 清空整个域名）': 'URLs to purge (comma separated; blank = whole zone)',
  '规则': 'Rules',
  '规则 JSON': 'Rule JSON',
  '规则不在最后 —— 它会把后面所有规则拦掉。': 'This rule is not last — it will swallow every rule after it.',
  '规则名字（可留空）': 'Rule name (optional)',
  '规则命中统计': 'Rule hit stats',
  '角色是白名单式的：operator 只放行列出的写接口，新增接口默认对它关闭。': 'Roles are allowlist-based: operator only gets the listed write endpoints; new endpoints are closed to it by default.',
  '设置分区': 'Settings sections',
  '设置后浏览器会弹 HTTP Basic 登录框': "Once set, browsers will show the HTTP Basic prompt",
  '设置密码': 'Set password',
  '详情': 'Details',
  '请求': 'Requests',
  '请求头（每行 Name: Value）': 'Request headers (one Name: Value per line)',
  '读不到 Docker：没有挂载 /var/run/docker.sock': 'Cannot reach Docker: /var/run/docker.sock is not mounted',
  '谁': 'Who',
  '谁在什么时候、从哪个 IP、改了什么。只记"改动作 + 失败请求"，查看类请求不记，避免把日志刷爆。': 'Who changed what, from which IP and when. Only mutations and failed requests are recorded — reads are skipped so the log stays readable.',
  '谁在什么设备上登录着，可以逐个踢掉': "Who is signed in on which device — kick them one by one",
  '谁在访问、哪条规则在接、面板日志实时流': "Who is visiting, which rule caught it, live panel log",
  '负载均衡策略': 'Load-balancing policy',
  '超时（秒）': 'Timeout (s)',
  '路径前缀': 'Path prefix',
  '路径包含…': 'Path contains…',
  '跳到规则页定位这条规则（路径 /term）': 'Jump to this rule on the rules page (path /term)',
  '跳到规则页定位这条规则（路径 /）': 'Jump to this rule on the rules page (path /)',
  '踢别人的会话 / 二次验证': 'Kick other sessions / two-factor',
  '转发时去掉路径前缀': 'Strip the path prefix when forwarding',
  '边缘缓存': 'Edge cache',
  '过滤关键字…': 'Filter keyword…',
  '过滤规则': 'Filter rules',
  '运维': 'Operator',
  '运维密码': 'Operator password',
  '运维用户名（留空 = 关闭）': 'Operator username (blank = off)',
  '运维账号（operator）': 'Operator account',
  '还没探测': 'not probed yet',
  '还没有分享链接': 'No share links yet',
  '还没有发过通知（配置 webhook 后，掉线/换域名会走这里）': 'No notifications yet (configure a webhook and down/domain-change messages show here)',
  '这些恢复码只显示这一次，请立刻抄到安全的地方（每张纸只能救一次命）。': 'These recovery codes are shown once — copy them somewhere safe (each one works once).',
  '这类）会被人扫。这里按「规则」和「来源 IP」统计被拒的次数。': '-style services get scanned. Rejections are grouped by rule and by source IP.',
  '退出全部设备': 'Sign out all devices',
  '通知': 'Notify',
  '通知 / Cloudflare 凭证 / 面板口令': 'Notifications / Cloudflare credentials / panel password',
  '通知记录': 'Notification history',
  '重新生成恢复码': 'Regenerate recovery codes',
  '重新预热': 'Warm again',
  '重试时长（秒）': 'Retry duration (s)',
  '量的是「你现在这个页面到手上」的真实链路：延迟 + 下载带宽 + 落在哪个 Cloudflare 机房': "Measures the real path to this page: latency + download bandwidth + which Cloudflare colo you land on",
  '钉钉机器人': 'DingTalk bot',
  '隧道、规则、流量的实时状态': "Live state of tunnels, routes and traffic",
  '面板把规则翻译成的 Caddy JSON —— 排查“为什么没生效”时直接看这个': "The Caddy JSON your routes turn into — look here first when something \"does not work\"",
  '面板日志缓存': 'Panel log buffer',
  '面板版本': 'Panel version',
  '面板要走 HTTPS 就挂证书并设置': "To serve the panel over HTTPS, mount a certificate and set",
  '面板（panel.jianghugs.shop）': 'Panel (panel.jianghugs.shop)',
  '页面导航': 'Page navigation',
  '额外参数': 'Extra arguments',
  '飞书机器人': 'Feishu bot',
  '高级：认证 / IP 白名单 / 方法 / 超时 / 头 / 负载均衡': 'Advanced: auth / IP allowlist / method / timeout / headers / load balancing',
  '）； 哪个域名 / 路径去哪个服务，由「': "). Which host / path goes to which service is decided by “",
  '，面板才能自动列出账号和域名。': "so the panel can list your account and zones automatically.",
  '：静态资源（/assets/*）本机已下发': ': static assets (/assets/*) are already served locally',
  '；没有权限就去后台手建，表达式一样）。': '; without permission, create it manually in the dashboard with the same expression).',
  '＋ 新建规则': "+ New route",
};
Object.assign(EN, EN_V0142);

// v0.14.2 第二批：动态区域里剩下的固定文案
const EN_V0142B = {
  '中': 'in',
  '看明细 →': 'details →',
  '必须和 Cloudflare → 隧道 → 公共主机名里填的那个域名一致（快速隧道可留空）': 'must match the public hostname you set in Cloudflare → Tunnels (leave empty for quick tunnels)',
  '最近访问日志里命中这条规则的次数（含 p95 耗时）': 'hits on this rule in the recent access log (with p95 latency)',
  'GET,POST（留空不限）': 'GET,POST (empty = any)',
  '（留空不限）': ' (empty = any)',
  '和': 'and',
  '。要让 Cloudflare 真缓存，还需要一条 Cache Rule （需 Token 带': ". For Cloudflare to actually cache these, add a Cache Rule (needs a token with",
  '加完 5~15 秒生效。': 'Takes 5–15 seconds to take effect.',
  'http://127.0.0.1:8080 或 ssh://localhost:22': 'http://127.0.0.1:8080 or ssh://localhost:22',
  '« 首页': '« First',
  '← 上一页': '← Prev',
  '下一页 →': 'Next →',
  '按最近一段访问日志聚合：每条规则被打中多少次、错误率、P95 延迟。': 'Aggregated from the recent access log: hits per rule, error rate and p95 latency.',
  'P50 / P95 / 最慢 (ms)': 'P50 / P95 / max (ms)',
  '0% 错误': '0% errors',
  '谁': 'Who',
  '5xx 比例偏高': '5xx ratio is high',
  '一个会话 = 一次登录：7 天免密、12 小时不动就失效。踢掉后那台设备需要重新登录。同一会话换了来源 IP 会打「换过 IP」标记并推一条通知（改面板口令会自动踢掉所有会话）。': 'One session = one login: remembered for 7 days, idle for 12 hours expires it. Kicking a session forces that device to log in again. A session that changes source IP gets an “IP changed” badge plus a notification (changing the panel password kicks every session).',
  '手机验证器 App 的 6 位数字，登录时多一道关': 'The 6-digit code from your authenticator app — one more gate at login',
  '开启后，浏览器登录要先输口令、再输验证器里的 6 位数字。curl / 脚本仍可用 Basic（当作机器凭证），所以别把账号口令写进公共脚本。': 'Once enabled, browser login needs the password and then the 6-digit code. curl and scripts can still use Basic auth (treated as a machine credential), so never put your password in a public script.',
  '用 Google Authenticator / 1Password / Authy 扫码': 'Scan with Google Authenticator / 1Password / Authy',
  '输入 App 当前显示的 6 位数字': 'Enter the 6-digit code your app shows',
  '测': 'Test',
  '删': 'Del',
  '复制': 'Copy',
  '关闭': 'Dismiss',
  '已运行': 'uptime',
  '保存': 'Save',
};
Object.assign(EN, EN_V0142B);

// v0.14.2 第三批：被标签拆成碎片的句子
const EN_V0142C = {
  '）； 哪个域名 / 路径去哪个服务，由「': "). Which host / path goes to which service is decided by “",
  '」决定。 快速隧道重启会换新域名，命名隧道域名固定。': "”. Quick tunnels get a new domain on restart; named tunnels keep theirs.",
  '。要让 Cloudflare 真缓存，还需要一条 Cache Rule （需 Token 带': ". For Cloudflare to actually cache these, add a Cache Rule (needs a token with",
  '谁在什么时候、从哪个 IP、改了什么': 'who changed what, from which IP, and when',
  '测': 'Test',
  '删': 'Del',
};
Object.assign(EN, EN_V0142C);

const EN_V0200 = {
  '最近两天': 'Last 2 days',
  '按日期查看审计日志': 'View audit log by date',
  '保留最近': 'Keep last',
  '天，每天一个文件': 'days, one file per day',
  '导出 CSV': 'Export CSV',
  '搜索审计日志': 'Search audit log',
};
Object.assign(EN, EN_V0200);

const EN_V0210 = {
  '监控面板': 'Monitoring',
  '从 Grafana 直接嵌进来的实时图': 'Live charts embedded straight from Grafana',
  '在 Grafana 打开 ↗': 'Open in Grafana ↗',
  '监控嵌入（Grafana）': 'Grafana embed',
  '把 Grafana 的单个图直接贴到首页': 'Paste individual Grafana panels onto the overview page',
  '开启嵌入': 'Enable embed',
  '在首页显示监控图': 'Show monitoring charts on the overview page',
  '仪表盘 uid/slug': 'Dashboard uid/slug',
  '主题': 'Theme',
  '跟随面板': 'Follow panel',
  '深色': 'Dark',
  '浅色': 'Light',
  '在 Grafana 打开仪表盘 ↗': 'Open dashboard in Grafana ↗',
  '要显示的图': 'Panels to show',
  '标题（可选）': 'Title (optional)',
  '高度': 'Height',
};
Object.assign(EN, EN_V0210);

const EN_V0220 = {
  "）； 哪个域名 / 路径去哪个服务，由「": "). Which host / path goes to which service is decided by “",
  "」决定。 快速隧道重启会换新域名，命名隧道域名固定。": "”. Quick tunnels get a new domain on restart; named tunnels keep theirs.",
  "静态网站（nginx:80）": "Static site (nginx:80)",
  "一键新建出口": 'Create exit in one go',
  "一条龙：建隧道 → 取 token → 写公共主机名（ingress）→ 建 CNAME → 落成本机出口 → 公网自测。 以前要在这四步里来回切后台，现在一次填完。": "All in one: create tunnel → fetch token → write the public hostname (ingress) → create CNAME → add the local exit → test it from the internet. Four dashboard round-trips collapsed into one form.",
  "公共主机名（完整域名）": "Public hostname (full domain)",
  "本机上游": "Local upstream",
  "同时加成本机出口并启动": "Also add it as a local exit and start it",
  "只演练（不调 Cloudflare，先看会做什么）": "Dry run — no Cloudflare calls, just show what would happen",
  "开始": "Started",
  "。要让 Cloudflare 真缓存，还需要一条 Cache Rule （需 Token 带": ". For Cloudflare to actually cache these, add a Cache Rule (needs a token with",
  "监控嵌入": "Monitoring embed",
  "配置即代码": "Config as code",
  "Grafana 侧要开两件事：": "Two things must be turned on in Grafana:",
  "里": "and",
  "， 以及让面板能匿名只读（": ", plus anonymous read access for the panel (",
  "打开、org_role = Viewer）—— 否则 iframe 里会是登录页。": "on, org_role = Viewer) — otherwise the iframe shows a login page.",
  "Grafana 地址": "Grafana URL",
  "要显示的图（panelId 在 Grafana 里「查看 → Inspect → Panel JSON」的 id 字段；最多 3 个）": "Panels to show (panelId is the \"id\" field in Grafana → View → Inspect → Panel JSON; up to 3)",
  "#1 标题（可选）": "#1 title (optional)",
  "#2 标题（可选）": "#2 title (optional)",
  "#3 标题（可选）": "#3 title (optional)",
  "#1 高度": "#1 height",
  "#2 高度": "#2 height",
  "#3 高度": "#3 height",
  "保存后在首页出现；改了地址/图号要重新保存。": "Appears on the overview after saving; re-save after changing the URL or panel ids.",
  "投影成一份声明式 JSON：导出、改、预览差异、整份应用": "Projects into one declarative JSON: export, edit, preview the diff, apply it as a whole",
  "载入当前声明": "Load current config",
  "预览差异": "Preview diff",
  "应用这份配置": "Apply this config",
  "存一份快照": "Save a snapshot",
  "看与上次应用的差异": "Diff against the last apply",
  "应用时以这份 JSON 为准：": "Applying treats this JSON as the source of truth:",
  "routes 全量替换": "routes are replaced wholesale",
  "、tunnels 按 id 合并（token 不导出，同 id 沿用旧值）。apply 前会自动落一份": "; tunnels are merged by id (tokens are never exported — the same id keeps its old value). A snapshot is written before apply:",
  "快照，出错可用下面的快照或「备份与回滚」退回。": " so you can roll back with the snapshots below or with Backups & restore.",
  "快照（": "Snapshots (",
  "份，点一行填回上面）": " — click one to load it above)",
  "Cloudflare 隧道面板": "Cloudflare Tunnel Panel",
  "二次验证码": "Two-factor code",
  "密码": "Password",
  "用户名": "Username",
  "登录": "Sign in",
  "登录面板": "Sign in to panel",
  "登录后 7 天内免登录；在「设置 → 登录会话」里可以查看并踢掉其它设备。": "Stays signed in for 7 days. Manage or revoke other devices under Settings → Sessions.",
  "记住这台设备（30 天）": "Remember this device (30 days)",
  "输入验证器 App 里的 6 位数字；也可以用恢复码（XXXX-XXXX）": "Enter the 6-digit code from your authenticator app — or use a recovery code (XXXX-XXXX)."
};
Object.assign(EN, EN_V0220);

const EN_V0221 = {
  "封禁": "Block",
  "解封": "Unblock",
  "已封禁": "blocked",
  "操作": "Action"
};
Object.assign(EN, EN_V0221);

const EN_V0230 = {
  "出口流量（按域名）": "Traffic by exit (host)",
  "多条隧道跑不同域名时，看谁在吃流量、谁在报错": "When several tunnels serve different domains: who gets the traffic, who errors",
  "统计时间窗口": "Statistics window",
  "最近 1 小时": "Last hour",
  "最近 6 小时": "Last 6 h",
  "最近 24 小时": "Last 24 h",
  "最近 72 小时": "Last 72 hours",
  "正在读取访问日志…": "Reading the access log…",
  "出口": "Exit",
  "域名": "Domain",
  "请求": "Requests",
  "流量": "Traffic",
  "（还没有公网域名）": "(no public domain yet)",
  "还没有出口": "No exits yet",
  "按域名统计（来自访问日志的 Host）": "Grouped by host from the access log"
};
Object.assign(EN, EN_V0230);

const EN_V0240 = {
  "通知通道（可以同时配多个，各自独立启用）": "Notification channels (several can run side by side, each with its own switch)",
  "名称": "Name",
  "格式": "Format",
  "地址": "Address",
  "加签密钥": "Signing secret",
  "启用": "Enable",
  "测试": "Test",
  "删除": "Remove",
  "清空": "Clear",
  "将清空": "will clear",
  "＋ 添加通道": "+ Add channel",
  "还需要": "needed",
  "有加签才需要": "only if signing is on",
  "不需要": "not needed",
  "已配置（留空不改）": "configured (leave blank to keep)",
  "还没有通道 —— 点下面「添加通道」（飞书 / 钉钉 / Bark / 通用 Webhook 都行）": "No channels yet — use \"Add channel\" below (Feishu / DingTalk / Bark / generic webhook)",
  "同一条通知会发到所有「启用」的通道；格式决定 payload 长相，填错地址保存时会被挡下。": "Every notification goes to all enabled channels; the format decides the payload and a mismatched address is rejected on save.",
  "没有通道时不会发任何通知。": "With no channel configured nothing is sent.",
  "填好地址后点「保存设置」才会生效": "Fill in the address, then press Save",
  "已移除，记得保存": "Removed — remember to save",
  "这条通道发送成功": "Test message delivered",
  "发送失败，看通知记录里的原因": "Delivery failed — see the notification log",
  "已发送": "Sent",
  "失败，见「通知记录」": "Failed — see the notification log",
  "清空所有通知通道？（关掉通知）": "Remove every notification channel (turn notifications off)?",
  "集群角色": "Cluster role",
  "业务请求": "Requests",
  "出口状态": "Exit status"
};
Object.assign(EN, EN_V0240);

const EN_V0250 = {
  "监控": "Monitor",
  "Prometheus 的 targets 与告警、Grafana 的图，都在这页看": "Prometheus targets, alerts and Grafana panels — all on one page",
  "抓取目标": "Scrape targets",
  "正在告警": "firing",
  "面板角色": "Panel role",
  "刷新": "Refresh",
  "打开 Grafana ↗": "Open Grafana ↗",
  "正常": 'OK',
  "DOWN": "DOWN",
  "未知": "unknown",
  "就绪": "ready",
  "未就绪": "not ready",
  "连不上": "unreachable",
  "任务": "Job",
  "实例": "Instance",
  "状态": "Status",
  "最近抓取": "Last scrape",
  "错误": "Error",
  "告警": "Alerts",
  "级别": "Severity",
  "开始": "Started",
  "说明": "Summary",
  "待定": "pending",
  "当前没有告警 —— 这是好事": "No alerts right now — good",
  "没有抓取目标": "No scrape targets",
  "秒前": "s ago",
  "分钟前": "min ago",
  "小时前": "h ago",
  "主实例": "leader",
  "备份（只读）": "standby (read-only)",
  "Prometheus 地址（监控页用）": "Prometheus URL (used by the Monitor page)",
  "面板会替你查 targets 与告警；留空 = 不查。": "The panel queries targets and alerts for you; leave blank to disable.",
  "来自 Prometheus 的规则（docs/prometheus-alerts.yml）": "Rules from Prometheus (docs/prometheus-alerts.yml)",
  "同一个控制台里看曲线，数据还是 Prometheus 的": "Curves in the same console, data still from Prometheus",
  "出口在线、规则命中、可疑访问都在「观测」页；这里只汇总外部监控系统的状态。": "Exit status, rule hits and suspicious access live on the Observe page; this page only summarises the external monitoring stack.",
  "正在查询…": "Querying…"
};
Object.assign(EN, EN_V0250);

// v0.28.0 登录页改版
const EN_LOGIN = {
  '把家里的服务，安全地放到公网': 'Put your home services online, safely',
  '多出口': 'Multiple exits',
  '快速隧道与命名隧道可以同时跑，换域名不用改配置': 'Quick and named tunnels run side by side — changing a hostname needs no config edits',
  '规则分流': 'Path-based routing',
  '一条隧道挂多个服务：路径分流、基础认证、IP 白名单': 'One tunnel, many services: path routing, basic auth, IP allow-lists',
  '看得见': 'Observability',
  '访问统计、审计日志、Prometheus 指标与告警': 'Access stats, audit log, Prometheus metrics and alerts',
  '开源 MIT': 'Open source, MIT',

  '切换语言': 'Switch language',
  '深浅色': 'Light / dark',
  '用面板账号登录。默认账号 admin，密码在首次部署时设置。': 'Sign in with your panel account. The default user is admin; set the password on first deploy.',
  '显示密码': 'Show password',
  '隐藏密码': 'Hide password',
  '登录中…': 'Signing in…',
  '下一步': 'Next',
  '登录失败': 'Sign-in failed',
  '网络错误：': 'Network error: ',
};
Object.assign(EN, EN_LOGIN);

// v0.28.3 登录页排版与错误态
const EN_V0283 = {
  '管理员登录': 'Admin sign-in',
  '登录面板': 'Sign in to panel',
};
Object.assign(EN, EN_V0283);
const EN_LOGIN2 = {
  '输入管理员账号登录': 'Sign in with your admin account',
  '记住这台设备 30 天': 'Remember this device for 30 days',
  '验证器 App 里的 6 位数字，或恢复码（XXXX-XXXX）': '6 digits from your authenticator app, or a recovery code (XXXX-XXXX)',
  '不勾选「记住这台设备」时，登录状态保留 7 天；随时可在「设置 → 登录会话」里查看并踢掉其它设备。':
    'Without "remember this device" a session lasts 7 days. You can review and revoke other devices under Settings → Sessions at any time.',
};
Object.assign(EN, EN_LOGIN2);

const EN_PAGES = {
  '加签密钥（可选）': 'Signing secret (optional)',
  '机器人安全设置里勾了「加签」才需要；只勾「自定义关键词」就留空': 'Only needed when the bot has signing enabled; leave empty if you use a keyword instead',
  '操作': 'Action',
  '清空已存密钥': 'Clear stored secret',
  '当前是只读账号，不能修改任何配置': 'Read-only account: changes are not allowed',

  "谁在访问、哪条规则在接、面板日志实时流": "Who is visiting, which rule caught it, live panel log",
  "自动刷新": "Auto refresh",
  "访问统计": "Access log",
  "全部状态": "All statuses",
  "只看 2xx": "Only 2xx",
  "只看 3xx": "Only 3xx",
  "只看 4xx": "Only 4xx",
  "只看 5xx": "Only 5xx",
  "只看错误（4xx + 5xx）": "Only errors (4xx + 5xx)",
  "全部时间": "All time",
  "最近 5 分钟": "Last 5 min",
  "最近 1 小时": "Last hour",
  "最近 24 小时": "Last 24 h",
  "读取中…": "Loading…",
  "审计日志": "Audit log",
  "谁在什么时候、从哪个 IP、改了什么。只记\"改动作 + 失败请求\"，查看类请求不记，避免把日志刷爆。": "Who changed what, from which IP, and when. Only write actions and failed requests are recorded — plain views are skipped so the log stays readable.",
  "面板日志": "Panel log",
  "只看错误": "Only errors",
  "隧道、规则、流量的实时状态": "Live state of tunnels, routes and traffic",
  "隧道出口": "Tunnels",
  "生效规则": "Active routes",
  "Caddy 分流": "Caddy dispatch",
  "请求总数": "Total requests",
  "管理 →": "Manage →",
  "代理规则": "Routes",
  "编辑 →": "Edit →",
  "流量趋势": "Traffic",
  "每小时请求数，红色是 4xx/5xx": "Requests per hour; red is 4xx/5xx",
  "最近 6 小时": "Last 6 h",
  "最近 12 小时": "Last 12 h",
  "出口在线历史": "Tunnel uptime",
  "每分钟采样，最多 4 小时": "Sampled every minute, up to 4 hours",
  "变更趋势": "Changes",
  "每小时面板被改动几次": "How many times the panel was changed per hour",
  "最近日志": "Recent logs",
  "实时推送，最多保留 1500 行": "Streamed live, last 1500 lines kept",
  "全部 →": "All →",
  "快捷动作": "Quick actions",
  "＋ 新建出口": "+ New tunnel",
  "＋ 新建规则": "+ New route",
  "一次性分享": "One-off share",
  "维护模式 / 备份": "Maintenance / backups",
  "Prometheus 指标": "Prometheus metrics",
  "决定「谁能看、去哪个服务」；顺序即优先级，第一条命中即停，没命中一律 404": "Decides who sees what and which service gets it. Order is priority — the first match wins, no match means 404.",
  "模拟匹配": "Match simulator",
  "保存规则": "Save routes",
  "规则列表": "Routes",
  "从模板添加…": "Add from template…",
  "＋ 添加规则": "+ Add route",
  "粘贴导入": "Paste & import",
  "有未保存的改动": "Unsaved changes",
  "导入到当前作用域": "Import into this scope",
  "不改配置，先看一条请求会被哪条规则接住": "No config change — just see which rule would catch a request",
  "域名（可留空）": "Hostname (optional)",
  "看命中哪条": "Which rule matches?",
  "站点、维护、安全、通知、面板登录与备份": "Site, maintenance, security, notifications, sign-in and backups",
  "保存设置": "Save settings",
  "只影响面板与 Caddy 的对外行为": "Only affects how the panel and Caddy behave externally",
  "面板标题": "Panel title",
  "Caddy 监听地址": "Caddy listen address",
  "改成别的端口后，隧道的上游也要一起改": "If you change this port, update each tunnel's upstream to match",
  "未命中规则的 404 文案": "404 body for unmatched paths",
  "维护模式": "Maintenance mode",
  "打开后整站返回 503，隧道和规则都不用动": "When on, everything returns 503 — no need to touch tunnels or routes",
  "开启维护模式": "Enable maintenance mode",
  "维护提示文案": "Maintenance message",
  "Retry-After（秒）": "Retry-After (seconds)",
  "IP 黑名单最先匹配；限流需要自定义 Caddy 镜像": "Blocklist is matched first; rate limiting needs a custom Caddy build",
  "全局 IP 黑名单（逗号分隔，支持 CIDR）": "Global IP blocklist (comma separated, CIDR ok)",
  "开启限流": "Enable rate limiting",
  "只在 `CADDY_RATELIMIT=1` + xcaddy 自定义镜像时生效，见 docs/RATELIMIT.md": "Only works with `CADDY_RATELIMIT=1` and a custom xcaddy image — see docs/RATELIMIT.md",
  "每秒请求数": "Requests per second",
  "突发上限": "Burst",
  "掉线通知": "Notifications",
  "出口掉线 / 换域名 / Caddy 下发失败时推一条": "Ping me when a tunnel dies, changes URL, or a Caddy push fails",
  "Webhook 地址": "Webhook URL",
  "通用 JSON": "Generic JSON",
  "钉钉机器人": "DingTalk bot",
  "飞书机器人": "Feishu bot",
  "相同事件冷却（秒）": "Cooldown per event (sec)",
  "比如出口掉线后 5 分钟内只提醒一次，避免反复刷屏；0 = 不冷却": "e.g. one alert per 5 minutes after a tunnel dies, so you are not spammed; 0 = no cooldown",
  "静默时段": "Quiet hours",
  "这段时间内不发通知（可跨零点，多段用逗号：12:00-13:30,23:00-07:00）": "No notifications during this window (may cross midnight; separate ranges with commas: 12:00-13:30,23:00-07:00)",
  "出口掉线": "Tunnel down",
  "快速隧道换域名": "Quick tunnel URL changed",
  "Caddy 下发失败": "Caddy push failed",
  "发测试通知": "Send test",
  "清空地址": "Clear URL",
  "面板登录": "Panel sign-in",
  "设置后浏览器会弹 HTTP Basic 登录框": "Once set, browsers will show the HTTP Basic prompt",
  "用户名（留空 = 关闭鉴权）": "Username (empty = auth off)",
  "更新登录方式": "Update sign-in",
  "登录会话": "Sessions",
  "谁在什么设备上登录着，可以逐个踢掉": "Who is signed in on which device — kick them one by one",
  "踢掉其它设备": "Sign out other devices",
  "一个会话 = 一次登录：7 天免密、12 小时不动就失效。踢掉后那台设备需要重新登录。": "One session = one sign-in: 7 days, expires after 12 hours idle. Kicked devices must sign in again.",
  "来源 IP": "Source IP",
  "登录时间": "Signed in",
  "最后活动": "Last active",
  "只读账号": "Read-only account",
  "给「只想看看状态」的人：能看所有页面，改不了任何配置": "For people who only need to look: every page readable, nothing writable",
  "只读用户名（留空 = 关闭）": "Read-only user (empty = off)",
  "只读密码": "Read-only password",
  "保存只读账号": "Save read-only account",
  "只读账号用浏览器 Basic 登录，GET 一律放行、写操作返回 403。首次设置必须同时给密码。": "Read-only accounts sign in with HTTP Basic: GET is allowed, writes return 403. The first time, a password is required.",
  "通知发送记录": "Notification history",
  "最近 50 条，包含被静默/冷却拦下的": "Last 50, including ones suppressed by quiet hours or cooldown",
  "备份与回滚": "Backups & rollback",
  "每次保存都会留一份，最多 20 份": "One snapshot per save, up to 20 kept",
  "导入 / 导出": "Import / export",
  "整份配置搬家；导出默认不含 token 与密码": "Move the whole config; exports omit tokens and passwords by default",
  "导出（脱敏）": "Export (redacted)",
  "导出（含 token）": "Export (with tokens)",
  "导入 JSON": "Import JSON",
  "版本 —": "Version —",
  "刷新系统信息": "Refresh system info",
  "面板要走 HTTPS 就挂证书并设置": "To serve the panel over HTTPS, mount a certificate and set",
  "重启容器；证书生成命令见 README §10。": "then restart the container. Certificate commands: README §10.",
  "本机容器、一次性分享、链路自测、Cloudflare API": "Local containers, one-off shares, chain self-test, Cloudflare API",
  "本机 Docker 容器": "Local Docker containers",
  "点「加规则」会把上游填好塞进规则列表，确认后再保存": "\"Add route\" pre-fills a route with this upstream — review it, then save",
  "一次性分享链接": "One-off share links",
  "到期自动从 Caddy 摘掉": "Removed from Caddy automatically when it expires",
  "有效分钟": "Valid minutes",
  "生成链接": "Create link",
  "链路自测": "Chain self-test",
  "直接打本机 Caddy，验证规则和认证是否生效": "Hits local Caddy directly to verify routes and auth",
  "Host / 域名": "Host / hostname",
  "下面这项专门验证 WebSocket：经本机 Caddy 走一次真实的 WS 握手，能到 101 就说明这条规则能承载网页终端 / Jupyter / 实时面板。": "This one verifies WebSocket: a real WS handshake through local Caddy. Getting 101 means the route can carry web terminals, Jupyter or live dashboards.",
  "WS 路径": "WS path",
  "测试 WebSocket 升级": "Test WebSocket upgrade",
  "量的是「你现在这个页面到手上」的真实链路：延迟 + 下载带宽 + 落在哪个 Cloudflare 机房": "Measures the real path to this page: latency + download bandwidth + which Cloudflare colo you land on",
  "一键测速": "Run benchmark",
  "下载大小": "Size",
  "还没测过。点「一键测速」：会打 10 次小请求量延迟，再下载一个测试文件量带宽，最后问一次本机 Caddy 的延迟做对照。": "Not measured yet. Click \"Run benchmark\": 10 tiny requests for latency, one test download for bandwidth, then local Caddy latency for comparison.",
  "Cloudflare API（可选）": "Cloudflare API (optional)",
  "填了 API Token，就能在面板里建隧道、建/删 DNS，不用来回切后台": "With an API token you can create tunnels and DNS records from here instead of switching dashboards",
  "验证 Token / 拉账号与域名": "Verify token / fetch account & zones",
  "保存 API 配置": "Save API config",
  "刷新云端隧道": "Refresh cloud tunnels",
  "新建隧道": "Create tunnel",
  "隧道名字": "Tunnel name",
  "绑定的域名（可留空）": "Hostname (optional)",
  "顺带建 CNAME": "Also create CNAME",
  "顺带在本机加一条出口": "Also add a local exit",
  "建完记得去 Cloudflare → 该隧道 → 路由 → 添加路由，把公共主机名指到本机 Caddy（HTTP → 127.0.0.1:8080）；只建 CNAME 会 1033。": "After creating, go to Cloudflare → that tunnel → Routes → Add route and point a public hostname at local Caddy (HTTP → 127.0.0.1:8080). A CNAME alone gives error 1033.",
  "Token 权限只要": "The token only needs",
  "两项就够；再加上": "permissions; add",
  "，面板才能自动列出账号和域名。": "so the panel can list your account and zones automatically.",
  "指向哪条隧道": "Point to tunnel",
  "最近创建的那条": "Most recently created",
  "建 CNAME": "Create CNAME",
  "按域名查记录": "Look up by hostname",
  "公共主机名（Public Hostname）只能在 Cloudflare 后台加": "A Public Hostname can only be added in the Cloudflare dashboard",
  "。API 建 CNAME 只是把域名指向隧道，真正「这个域名走 127.0.0.1:8080」的映射还在后台 → 你的隧道 → 路由 → 添加路由。CNAME 建好但没加主机名时，打开域名会是 Cloudflare 1033 错误。": ". The API call only points the hostname at the tunnel; the actual \"this hostname goes to 127.0.0.1:8080\" mapping still lives under dashboard → your tunnel → Routes → Add route. With a CNAME but no public hostname, the domain returns Cloudflare error 1033.",
  "生成的 Caddy 配置": "Generated Caddy config",
  "面板把规则翻译成的 Caddy JSON —— 排查“为什么没生效”时直接看这个": "The Caddy JSON your routes turn into — look here first when something \"does not work\"",
  "生成并查看": "Generate & view",
  "每条出口 = 一个独立的 cloudflared 进程，可以同时运行多条": "Each exit = its own cloudflared process; run as many as you like",
  "全部启动": "Start all",
  "全部停止": "Stop all",
  "出口只负责把公网流量送进本机 Caddy（": "An exit only delivers public traffic into local Caddy (",
  "）； 哪个域名 / 路径去哪个服务，由「": "). Which host / path goes to which service is decided by “",
  "」决定。 快速隧道重启会换新域名，命名隧道域名固定。": "”. Quick tunnels get a new domain on restart; named tunnels keep theirs.",
  "新建出口": "New tunnel",
  "快速隧道零配置；命名隧道要先在 Cloudflare 建隧道拿 token": "Quick tunnels need nothing; a named tunnel needs one created in Cloudflare first (then paste its token)",
  "快速隧道（临时域名）": "Quick tunnel (temp domain)",
  "命名隧道（自己的域名）": "Named tunnel (own domain)",
  "上游地址": "Upstream URL",
  "公网域名": "Public hostname",
  "创建并启动": "Create & start",
};

// v0.29.7：顶部横幅改成大白话 + 可关闭
const EN_V02923 = {
  '一键体检': 'Health check',
  '一键体检：12 项检查一次跑完': 'Run all checks at once',
  '重启（域名不变）': 'Restart (hostname kept)',
  '操作 ⋯': 'Actions ⋯',
};
Object.assign(EN, EN_V02923);

const EN_V0297 = {
  '边缘缓存还没预热过，第一个访客要等资源从源站拉一遍。点':
    'The edge cache has never been warmed, so the first visitor waits for assets from origin. Click',
  ' 先跑一次就好。': ' once and it is done.',
  '面板换过版本（': 'The panel was upgraded (',
  '），边缘缓存里还是上一版的资源，首个访客会慢一点。点':
    '); the edge cache still holds the previous version, so the first visitor is slower. Click',
  ' 重新预热': ' Re-warm',
  ' 把新资源准备好（十几秒）。': ' to prepare the new assets (~15s).',
  '关闭这条提示': 'Dismiss this notice',
  '关闭': 'Dismiss',
  '跟随面板（推荐）': 'Follow panel (recommended)',
  '固定深色': 'Always dark',
  '固定浅色': 'Always light',
};

// v0.29.10：一键体检
const EN_V02916 = {
  '出口链路稳定性': 'Exit link stability',
  '没有在运行的出口': 'No running exit',
  '最近 10 分钟没有网络重连': 'No network reconnects in the last 10 minutes',
  '网络重连': 'Network reconnects',
};
Object.assign(EN, EN_V02916);

const EN_V02937 = {
  '怎么申请隧道 token': 'How to get a tunnel token',
  '在 Cloudflare 建一条隧道、拿到 token、接到出口里': 'Create a tunnel in Cloudflare, grab its token, plug it into an exit',
  '怎么申请隧道': 'Tunnel token',
  '展开看步骤与常见错误': 'Show steps and common errors',
  '现象': 'Symptom',
  '原因 / 处理': 'Cause / fix',
  '更省事的做法：出口页右上角「': 'Easier: use "',
  '一键新建出口': 'Create exit in one go',
};
Object.assign(EN, EN_V02937);

const EN_V02910 = {
  "一键体检": "Health check",
  "面板 / Caddy / 出口 / Prometheus / Grafana / 磁盘，一次查完，每条都给结论和怎么办": "Panel, Caddy, exits, Prometheus, Grafana and disk — all at once, each with a verdict and what to do",
  "开始体检": "Run check",
  "还没查过。点右上角「开始体检」，大约 3 秒。": "Not run yet. Hit \"Run check\" (about 3 seconds).",
  "体检中…": "Checking…",
  "重新体检": "Run again",
  "正在查（每个依赖最多等 3 秒）…": "Checking (each dependency gets up to 3 seconds)…",
  "状态": "Status",
  "项目": "Check",
  "结果": "Result",
  "怎么办": "What to do",
  "耗时": "Time",
  "通过": "Pass",
  "注意": "Warn",
  "失败": "Fail",
  "版本与代码一致": "Version and code match",
  "实例角色": "Instance role",
  "Caddy 管理接口": "Caddy admin API",
  "规则数一致": "Route count matches",
  "规则遮蔽": "Shadowed routes",
  "Prometheus 抓到面板": "Prometheus scrapes panel",
  "数据盘空间": "Data disk space",
  "状态文件": "State file",
  "没拿到体检结果": "No result",
  "体检没跑成": "Check failed",
};
Object.assign(EN, EN_V02910);
Object.assign(EN, EN_V0297);

// v0.29.8：Grafana 局域网直连
const EN_V0298 = {
  '局域网直连': 'LAN direct',
  '局域网直连地址（可选）': 'LAN address (optional)',
  '图直接从': 'Panels load straight from',
  '取，没走 Cloudflare 隧道': ', skipping the Cloudflare tunnel',
  'Grafana 已连上，正在画图…': 'Grafana connected, drawing…',
};
Object.assign(EN, EN_V0298);

// v0.29.12：体检历史条 + 备份槽位标注
const EN_V02912 = {
  '备份槽位': 'Standby slot',
  '这是备份槽位（另一色在跑），滚动升级时会互换，不是故障': 'This is the standby slot (the other colour is serving); they swap on rolling upgrade, so it is not a fault',
  '最近 7 次体检（左旧右新）': 'Last 7 checks (oldest on the left)',
  '体检历史': 'Check history',
};
Object.assign(EN, EN_V02912);

Object.assign(EN, EN_PAGES);

function langOf(req) {
  const raw = String((req && req.headers && req.headers.cookie) || '');
  const m = raw.match(new RegExp(COOKIE + '=([^;]+)'));
  const v = m ? decodeURIComponent(m[1]).trim() : '';
  return LANGS.includes(v) ? v : 'zh';
}

/** chrome 服务端文案：中文原样返回，英文查表 */
function t(lang, zh) {
  return lang === 'en' ? (EN[zh] || zh) : zh;
}

/** 注入给前端用的字典（JSON 字面量） */
function clientDict() {
  return JSON.stringify(EN).replace(/</g, '\\u003c');
}


const EN_V0300 = {
  '全部': 'All',
  '快速（跳过出口探测）': 'Quick (skip exit probe)',
  '最早': 'Oldest',
  '最新': 'Latest',
  '有警告': 'Warning',
  '有失败': 'Failed',
  '更早的被丢弃': 'Older entries dropped',
  'Prometheus 每 15 秒抓一次面板的 /metrics（免登录）': 'Prometheus scrapes /metrics every 15 seconds (no login needed)',
  '面板自己也会算一部分：出口在线、规则命中、可疑访问都在「观测」页；这里只汇总外部监控系统的状态。 没有 Prometheus 时可以在': 'The panel tracks some of this itself: exit liveness, rule hits and suspicious requests live on the Observe page. This page only summarises the external monitoring stack. Without Prometheus, use',
  '里一键起一套（含告警规则与 Grafana 面板）。': 'to bring up a whole stack in one go (alert rules and Grafana dashboards included).',
  '更多筛选': 'More filters',
  '全部动作': 'All actions',
  '只看失败': 'Failures only',
  '展开': 'Expand',
  '实时推送，最新 6 行（展开后最多 1500 行）': 'Live stream, latest 6 lines (up to 1500 when expanded)',
  '新建出口、新建规则、一次性分享、访问统计、维护模式 / 备份、Prometheus 指标 —— 都收进了命令面板，不用翻到页尾找按钮。': 'New exit, new rule, one-time share, access stats, maintenance / backup and Prometheus metrics all live in the command palette — no need to scroll to the bottom of the page.',
  '打开命令面板 ⌘K': 'Open command palette ⌘K',
  '更多 ▾': 'More ▾',
  '命中统计': 'Hit stats',
  '常用': 'Common',
  '进阶': 'Advanced',
  '打开': 'Open',
  'Cloudflare 控制台': 'Cloudflare dashboard',
  '→ 选': '→ choose',
  '→ 起个名字保存。': '→ name it and save.',
  '页面给的安装命令里，': 'In the install command the page shows you,',
  '后面那串（': 'the long string after it (',
  '184 字符、': '184 characters, starting with',
  '开头': 'is the token;',
  '）就是 token；也可以在 Tunnels 列表里这一行右侧的 token 图标再取一次（': ') is the token. You can also fetch it again from the token icon on the right of that row in the Tunnels list (',
  '会让旧 token 立刻失效）。': 'invalidates the old token immediately).',
  '切到': 'Switch to',
  '加一条：Subdomain': 'add one record: Subdomain',
  '（指向面板的 Caddy）。': '(pointing at the panel Caddy).',
  '这一步不做，访问域名就是 1033。': 'Skip this and the hostname returns 1033.',
  'DNS 会自动生成': 'DNS is created automatically',
  '，确认是橙云（Proxied）。': ', make sure it is orange-clouded (Proxied).',
  '回面板': 'Back in the panel',
  '出口 → 命名隧道': 'Exits → Named tunnel',
  '粘贴 token 并保存。整条': 'paste the token and save. Pasting the whole',
  '命令直接粘进去也可以，面板会把 token 抠出来。': 'command works too — the panel picks the token out of it.',
  '验收：': 'Verify:',
  '返回 200/302 且带': 'returns 200/302 with',
  '；面板「一键体检」里的「出口」一项会同时看进程与公网可达性。': '; the Exit item in the panel self-check looks at both the process and public reachability.',
  '」会一次做完「建隧道 → 取 token → 写 ingress → 建 CNAME → 本地接入」，勾「只演练」可以先看计划。完整版见': 'does tunnel creation → token → ingress → CNAME → local wiring in one go; tick "dry run" to preview the plan first. Full version:',
  '隧道没写 ingress（Public Hostnames 没加）': 'the tunnel has no ingress (no Public Hostname added)',
  '隧道通了但 Caddy 没接住：上游挂了或规则没命中，去「规则 → 模拟匹配」查': 'the tunnel is up but Caddy did not take it: upstream down or no rule matched — check Rules → Simulate match',
  '显示「尚未检测到连接」': 'shows "no connection detected yet"',
  'token 复制不全，或被 Refresh 过': 'the token was truncated or rotated by Refresh',
  '重连次数一直涨': 'reconnects keep climbing',
  'QUIC 被中途掐断：出口协议从': 'QUIC is being cut mid-flight: switch the exit protocol from',
  '改': 'to',
  '建议填。面板自己用': 'Recommended. The panel itself uses',
  '打开时优先走这个地址， 嵌入图几乎立刻出来；而经 Cloudflare 隧道（https 页面）首次加载要 40 秒以上，那时会自动退回上面的 Grafana 地址。 https 页面里不会用这个 http 地址（会被浏览器当混合内容拦掉）。': 'and prefers this address, so the embed appears almost instantly. Over the Cloudflare tunnel (an https page) the first load takes 40s or more and it falls back to the Grafana address above. On an https page this http address is never used (browsers block it as mixed content).',
  '「跟随面板」会按当前页面主题给嵌入图传': '"Follow panel" passes the current page theme to the embed',
  '，浅色页面里就不会出现一整块黑底。': ', so light pages do not get a big black block.',
  '告警回调令牌（Alertmanager → 面板）': 'Alert callback token (Alertmanager → panel)',
  '生成 / 查看': 'Generate / view',
  '把 Prometheus 的告警路由到 Alertmanager 后，在 alertmanager.yml 里加': 'After routing Prometheus alerts to Alertmanager, add this to alertmanager.yml',
  '—— 面板收到后会按你配的通知通道转发（事件名': '— the panel then forwards it to your configured notification channels (event name',
  '里有一键起一套的 compose。': 'has a one-command compose stack.',
  '改完记得保存 —— 保存后才会下发给 Caddy / cloudflared。': 'Save after editing — nothing is pushed to Caddy / cloudflared until you save.',
  'README 徽章': 'README badge',
  '静态资源（/assets/*）本机已下发': 'Static assets (/assets/*) served locally',
  '清理与预热': 'Purge & warm-up',
  'DNS 记录（只建 CNAME）': 'DNS records (CNAME only)',
  '面板自己也会算一部分：出口在线、规则命中、可疑访问都在「观测」页；这里只汇总外部监控系统的状态。': 'The panel tracks some of this itself: exit liveness, rule hits and suspicious requests live on the Observe page. This page only summarises the external monitoring stack.',
  '没有 Prometheus 时可以在': 'Without Prometheus, use',
  '以及让面板能匿名只读（': 'and to let the panel be read anonymously (',
  '打开时优先走这个地址，': 'and prefers this address,',
  '嵌入图几乎立刻出来；而经 Cloudflare 隧道（https 页面）首次加载要 40 秒以上，那时会自动退回上面的 Grafana 地址。': 'so the embed appears almost instantly. Over the Cloudflare tunnel (an https page) the first load takes 40s or more and it falls back to the Grafana address above.',
  'https 页面里不会用这个 http 地址（会被浏览器当混合内容拦掉）。': 'On an https page this http address is never used (browsers block it as mixed content).',
  '一条龙：建隧道 → 取 token → 写公共主机名（ingress）→ 建 CNAME → 落成本机出口 → 公网自测。': 'All in one: create tunnel → fetch token → write the public hostname (ingress) → create the CNAME → wire the local exit → public self-test.',
  '以前要在这四步里来回切后台，现在一次填完。': 'You used to bounce between four screens; now it is a single form.',
  '。要让 Cloudflare 真缓存，还需要一条 Cache Rule': '. For Cloudflare to actually cache, you still need a Cache Rule',
  '（需 Token 带': '(the token needs',
  '哪个域名 / 路径去哪个服务，由「': 'Which domain / path goes to which service is decided by "',
  '」决定。': '".',
  '快速隧道重启会换新域名，命名隧道域名固定。': 'Quick tunnels get a new hostname on restart; named tunnels keep theirs.',
};
Object.assign(EN, EN_V0300);

const EN_V0310 = {
  '版本': 'Version',
  '版本与回滚': 'Version & rollback',
  '当前': 'Current',
  '刷新': 'Refresh',
  '本机镜像：': 'Local images: ',
  '回滚会重建容器，页面会短暂 502（约 15–30 秒），期间不要关闭浏览器。': 'Rolling back recreates the container; the page will 502 briefly (15–30s). Keep this tab open.',
  '回滚到这个版本': 'Roll back to this version',
};
Object.assign(EN, EN_V0310);

const EN_V0320 = {
  'Caddy 自身日志': 'Caddy own log',
  '最近 100 行': 'Last 100 lines',
  '最近 200 行': 'Last 200 lines',
  '最近 500 行': 'Last 500 lines',
  '当前 —': 'current —',
  '。回滚会重建容器、15–30 秒不可用；只能回到本机已有的镜像，不会联网拉取。':
    '.Rolling back recreates the container (15–30s downtime); only images already on this machine can be used — nothing is pulled from the network.',
};
Object.assign(EN, EN_V0320);

const EN_V0330 = {
  '域名体检': 'Domain checkup',
  '一条链路查到断点：规则命中 → 隧道出口 → 经本机 Caddy → 上游服务 → 公网 → 拦截策略': 'Follow one request end to end: rule match, tunnel, local Caddy, upstream, public edge, blocking policy',
  '开始体检': "Run check",
  '路径': 'Path',
  '从公网实测（经 Cloudflare）': 'Also test from the public edge (via Cloudflare)',
  '填域名点「开始体检」。勾上「从公网实测」会真的从 Cloudflare 绕一圈，慢一点但能看出外部视角。': 'Enter a domain and run the checkup. Tick the public test to go through Cloudflare — slower, but it shows the outside view.',
  '正常': 'OK',
  '注意': "Warn",
  '失败': "Fail",
  '跳过': 'Skipped',
  '规则命中': 'Rule match',
  '隧道出口': 'Tunnels',
  '经本机 Caddy': 'Via local Caddy',
  '上游服务': 'Upstream',
  '备用上游': 'Backup upstream',
  '公网（经 Cloudflare）': 'Public edge (Cloudflare)',
  '拦截策略': 'Blocking policy',
  '全链路': 'Whole chain',
  '正在体检…': 'Checking…',
  '每一段都正常': 'Every segment looks fine',
};
Object.assign(EN, EN_V0330);

const EN_V0340 = {
  '全选': 'Select all',
  '已选': 'Selected ',
  '条': ' rules',
  '启用': "Enable",
  '停用': 'Disable',
  '改上游…': 'Change upstream…',
  '换出口…': 'Move to exit…',
  '取消选择': 'Clear selection',
};
Object.assign(EN, EN_V0340);

const EN_V0350 = {
  '下钻': 'Drill down',
  '还没有选择下钻对象': 'Pick a rule, host, or status code to drill into.',
};
Object.assign(EN, EN_V0350);

const EN_V0360 = {
  '上游健康': 'Upstream health',
  '服务端每 60 秒探一次每条规则的上游 TCP，这里汇总 24 小时': 'The panel TCP-probes every rule upstream every 60s; here is the 24h summary.',
  '没有可探测的上游（停用规则不计）——启用规则后，服务端每分钟探一次': 'No probeable upstreams (disabled rules excluded). Enable a rule and the panel probes it every minute.',
  '还没有历史：服务端每 60 秒探一次，过几分钟再来看': 'No history yet — the panel probes every 60s, check back in a few minutes.',
  '次采样': 'samples',
  '条上游': 'upstreams',
};
Object.assign(EN, EN_V0360);
const EN_V0370 = {
  '二维码': 'QR code',
  '复制链接': 'Copy link',
  '已过期': 'Expired',
};
Object.assign(EN, EN_V0370);

const EN_V0380 = {
  '规则级限流（需带 rate_limit 模块的 Caddy）': 'Per-rule rate limit (needs Caddy with rate_limit module)',
  '每秒请求上限 rps': 'Requests per second (rps)',
  '突发 burst（暂存，Caddy 插件不生效）': 'Burst (stored only; Caddy plugin ignores it)',
};
Object.assign(EN, EN_V0380);

const EN_V0390 = {
  '路径重写 from（前缀）': 'Rewrite from (path prefix)',
  '路径重写 to（替换成）': 'Rewrite to (replacement prefix)',
  '转发时去掉路径前缀（与重写二选一）': 'Strip path prefix on forward (mutually exclusive with rewrite)',
};
Object.assign(EN, EN_V0390);
const EN_V0400 = {
  '证书到期': 'Certificate expiry',
  '从 Cloudflare 拉当前 zone 的边缘证书，快到期会标黄标红': 'Edge certificates from Cloudflare; expiring soon are highlighted.',
  '这个 zone 没有边缘证书（可能是 SaaS zone 或还没启用 Universal SSL）': 'No edge certificates in this zone (SaaS zone or Universal SSL not enabled).',
  '类型': 'Type',
  '到期': 'Expires',
  '剩余': 'Left',
  '天': 'd',
  '自动续期': 'Auto-renew',
};
Object.assign(EN, EN_V0400);
const EN_V0420 = {
  '其他节点': 'Other nodes',
  '把别的机器上的面板 /healthz 收进来做只读观测（在「设置」里配置节点）': 'Pull /healthz from panels on other machines for read-only observation (configure in Settings)',
  '没有配置其他节点。去「设置 → 其他节点」加一行': 'No other nodes configured. Go to Settings → Other nodes and add a line',
  '读不到节点状态': 'Cannot read node status',
  '本机': 'This machine',
  '在线': 'Online',
  '离线': 'Offline',
  '隧道': 'tunnels',
  '其他节点（多机器 federation）': 'Other nodes (multi-machine federation)',
  '把别的机器上的面板收进来，监控页会聚合成一张节点表（只读观测，不共享数据）': 'Pull in panels from other machines; the Monitor page aggregates them into one table (read-only, no data sharing)',
  '每行一个节点，格式：': 'One node per line, format:',
  'id 名称 url': 'id name url',
  '（空格分隔）。例如：': '(space-separated). Example:',
};
Object.assign(EN, EN_V0420);
const EN_V0410 = { '新设备登录': 'New device sign-in', '新设备登录面板': 'New device signed in to panel' };
Object.assign(EN, EN_V0410);


const EN_V0430 = {
  '用户与权限': 'Users & permissions',
  '新建的用户默认只读；勾上权限点才会放开对应能力': 'New users are read-only by default; tick a permission to open that capability',
  '初始密码': 'Initial password',
  '只读（默认）': 'Read-only (default)',
  '自定义': 'Custom',
  '备注（可选）': 'Note (optional)',
  '添加用户': 'Add user',
  '用户': 'User',
  '权限': 'Permissions',
  '最后登录': 'Last sign-in',
  '内置管理员（就是「面板登录」那栏的账号）不在这张表里：不能删、不能降权。只读用户可以看所有页面，写操作会被后端拦成 403。改角色或勾权限不用重新登录，下一个请求就生效；改密码、停用、删号会立刻踢掉这个账号的全部会话。管理员角色等于全部权限，自定义角色按勾选的权限点放行。': 'The built-in admin (the account in "Panel sign-in") never appears in this table: it cannot be deleted or downgraded. Read-only users can open every page, while write calls are blocked with 403. Changing a role or ticking permissions takes effect on the next request, with no need to sign in again; changing a password, disabling or deleting a user kills every session of that account immediately. The Admin role means all permissions; the Custom role allows exactly the permissions ticked.',
};
Object.assign(EN, EN_V0430);

// v0.29.74 首次配置向导（/setup）
const EN_V0440 = {
  '首次配置': 'First-time setup',
  '面板还没连上 Cloudflare。按下面四步走完，公网就能访问了；没配完之前，「隧道出口 / 代理规则 / 工具箱 / 设置」会一直把你送回这里。': 'The panel is not connected to Cloudflare yet. Finish the four steps below and your services become reachable from the internet; until then Tunnels / Proxy rules / Toolbox / Settings keep sending you back here.',
  '先看看总览': 'Go to overview',
  '进度': 'Progress',
  '填 Cloudflare 凭证': 'Enter your Cloudflare credentials',
  '建隧道、写 DNS 都要它，三分钟能拿完': 'Needed for tunnels and DNS records - about three minutes of work',
  '怎么申请 API Token（点开看步骤）': 'How to create an API Token (click to expand)',
  'Cloudflare 后台 → 右上头像 →': 'Cloudflare dashboard, avatar in the top right, then',
  '权限加三条：': 'Add three permissions:',
  'Account Resources 选你的账号，Zone Resources 选要用的域名；创建后 token': 'Set Account Resources to your account and Zone Resources to the domain you use. After creating, the token',
  '只显示一次': 'is shown only once',
  '，当场复制。': ', so copy it right away.',
  'Account ID 在后台首页右侧栏（或域名 Overview 页右下角）；Zone ID 在目标域名 Overview 页右下角。': 'The Account ID is in the right sidebar of the dashboard home (or at the bottom right of a domain Overview page); the Zone ID is at the bottom right of the target domain Overview page.',
  'Zone ID（域名 ID）': 'Zone ID (domain ID)',
  '填了才能自动建 CNAME；不填就得自己在后台建': 'Needed to create the CNAME automatically; leave it empty and you must add the record yourself',
  '保存并验证': 'Save and verify',
  '建隧道出口': 'Create a tunnel exit',
  '一键把 Cloudflare 隧道、公共主机名、DNS 记录和本机出口都建好': 'Create the Cloudflare tunnel, public hostname, DNS record and local exit in one go',
  '要写在 Cloudflare 里的完整域名，不带 http://': 'The full hostname to use in Cloudflare, without http://',
  '上游（本机服务）': 'Upstream (local service)',
  '面板默认走 Caddy 的 8080': 'The panel goes through Caddy on 8080 by default',
  '开始建': 'Create now',
  '先看会做什么': 'Preview the plan',
  '建面板入口规则': 'Add the panel entry rule',
  'Caddy 按「域名 + 路径」把请求转给上游；面板自己要一条': 'Caddy forwards requests by host and path; the panel needs a rule of its own',
  '面板自己的端口（本机 8090/8095 哪一色在跑就用哪个）': "The panel's own port (use whichever of 8090 and 8095 is running)",
  '建这条规则': 'Add this rule',
  '公网自测，然后收工': 'Public self-test, then you are done',
  '六段链路逐段给结论：规则 → 出口 → Caddy → 上游 → 公网 → 拦截': 'Six links checked one by one: rule, exit, Caddy, upstream, public, blocks',
  '跑一次自测': 'Run the self-test',
  '完成配置': 'Finish setup',
  '先跳过': 'Skip for now',
  'Cloudflare 那边还没准备好、或者你在别处先配着，可以先跳过把这页关掉': 'If Cloudflare is not ready yet, or you are configuring it somewhere else, you can skip and close this page',
  '我知道还没配完，先跳过': 'I know it is not finished - skip for now',
  '跳过会记审计；之后在「设置 → 首次配置向导」可以重新打开': 'Skipping is recorded in the audit log; you can reopen the wizard later in Settings, First-time setup',
};
Object.assign(EN, EN_V0440);
// v0.29.78：首次配置向导入口 + 监控页 HA 两色
const EN_V0450 = {
  '首次配置向导': 'Setup wizard',
  '没连 Cloudflare 时，面板会把「隧道出口 / 代理规则 / 工具箱 / 设置」四个配置页锁住，只能按向导一步步配': 'Until Cloudflare is connected, the panel locks the Tunnels, Rules, Toolbox and Settings pages so you finish the wizard first',
  '重新打开向导': 'Reopen the wizard',
  '已经配好、或者当初点了「先跳过」的机器，可以随时重跑一遍；重跑只影响面板自己的引导状态，不会动机器上已有的隧道和规则。': 'Machines already configured (or that chose to skip) can re-run the wizard anytime; it only resets this panel\'s onboarding state and never touches existing tunnels or rules',
  'HA 两色': 'HA slots',
  'blue :8090 / green :8095 各自的健康快照；平时只有 leader 干活，备的那一色也该是健康的': 'Health snapshot of blue :8090 and green :8095; only the leader does the work, but the standby slot should be healthy too',
};
Object.assign(EN, EN_V0450);

// v0.29.79 异地备份（SSH）
const EN_V0460 = {
  '异地备份': 'Offsite backup',
  '异地备份（SSH）': 'Offsite backup (SSH)',
  '把 state.json、规则备份、配置快照打包推到另一台机器。私钥只存在本机（data/remote-backup，权限 600），界面只显示指纹':
    'Pushes state.json, rule backups and config snapshots to another machine. The private key stays on this host only (data/remote-backup, mode 600); the UI shows just its fingerprint',
  '目标机要能 SSH 登录': 'The target must accept SSH login',
  '端口': 'Port',
  '远端目录': 'Remote directory',
  '不存在会自动创建': 'Created if missing',
  '远端保留份数': 'Copies to keep remotely',
  '间隔（小时）': 'Interval (hours)',
  '启用定时备份（只在主实例上跑，每 10 分钟检查一次）': 'Enable scheduled backups (leader only, checked every 10 minutes)',
  'SSH 私钥': 'SSH private key',
  '还没有私钥': 'No key yet',
  '保存配置': 'Save settings',
  '保存私钥': 'Save key',
  '测试连接': 'Test connection',
  '立即备份一次': 'Back up now',
  '目标机只需要': 'The target only needs',
  '，不要求装 rsync。备份内容是': '; rsync is not required. Backed up files:',
  '。私钥在容器里若能直接被 ssh 读到即可，口令登录不支持（BatchMode）。':
    '. The key must be readable by ssh inside the container; password auth is not supported (BatchMode).',
};
Object.assign(EN, EN_V0460);

// ---- v0.29.80：计划任务面板 ----
const EN_V0470 = {
  '计划任务': 'Scheduled jobs',
  '宿主机 cron 的快照（面板容器看不到 crontab，由 tools/cron-status.sh 每 5 分钟写一份）': 'Snapshot of host cron (the panel container cannot see crontab; tools/cron-status.sh writes it every 5 minutes)',
  '读不到计划任务：': 'Cannot read scheduled jobs: ',
  '宿主机还没写过 cron 快照': 'The host has not written a cron snapshot yet',
  '立即执行': 'Run now',
  '最近输出': 'Recent output',
  '最近写入': 'Last written',
  '从未运行': 'never',
  '（空）': '(empty)',
  '无输出': 'no output',
  '改 crontab 后等 5 分钟，或点刷新。': 'After editing crontab wait 5 minutes, or click refresh.',
  '快照时间：': 'Snapshot: ',
  '上一次手动执行：': 'Last manual run: ',
  'Prometheus 告警（转发到上面这些通道）': 'Prometheus alerts (forwarded to the channels above)',
};
Object.assign(EN, EN_V0470);

// ---- v0.29.80：API 令牌 ----
const EN_V0480 = {
  'API 令牌': 'API tokens',
  '给脚本、CI、外部监控用的长期凭据（Authorization: Bearer）。不产生登录会话，吊销立即生效': 'Long-lived credentials for scripts, CI and external monitoring (Authorization: Bearer). No login session; revocation is immediate',
  '名称': 'Name',
  '例如：备份脚本 / 巡检机器人': 'e.g. backup script / watchdog bot',
  '只给你自己辨认用': 'Only for your own reference',
  '有效期（天）': 'Valid for (days)',
  '0 = 不过期': '0 = never expires',
  '0 表示长期有效；建议按用途设一个，到期自动失效': '0 means no expiry; better to set one per purpose so it dies on its own',
  '这个令牌能做什么': 'What this token may do',
  '只读接口（GET）所有令牌都能调；写接口按这里勾的权限点放行': 'All tokens may call read-only (GET) endpoints; writes follow the points ticked here',
  '生成令牌': 'Create token',
  '令牌': 'Token',
  '权限点': 'Permissions',
  '最近使用': 'Last used',
  '吊销': 'Revoke',
  '停用': 'Disable',
  '启用': 'Enable',
  '启用中': 'active',
  '已停用': 'disabled',
  '从未使用': 'never used',
  '还没有令牌。上面填个名字、勾几个权限点就能生成。': 'No tokens yet. Fill in a name, tick a few permissions, then create one.',
  '读不到令牌：': 'Cannot read tokens: ',
  '吊销这个令牌？正在用它跑的脚本会立刻 401。': 'Revoke this token? Scripts using it will get 401 immediately.',
  '用法：': 'Usage: ',
};
Object.assign(EN, EN_V0480);

// v0.29.81 分享访问统计
const EN_V0490 = {
  '统计': 'Stats',
  '读取日志…': 'Reading log…',
  '这个窗口内没有访问记录。': 'No access in this window.',
  'Caddy 访问日志还读不到（可能刚重建）。': 'Caddy access log is not readable yet (maybe just rebuilt).',
  '只读账号：访客 IP / UA 明细已隐藏。': 'Read-only account: visitor IP / UA details are hidden.',
  '统计窗口': 'Window',
  '小时，取自 Caddy 访问日志': 'h, computed from the Caddy access log',
  '（日志量大，较早部分可能没算全）': ' (heavy log, earlier part may be missing)',
  '次': 'hits',
  '个来源': 'sources',
  '最近': 'last',
  '时间': 'Time',
  '来源 IP': 'Source IP',
  '状态': 'Status',
};
Object.assign(EN, EN_V0490);


const EN_V0860 = {
  '3 天以上的口径来自小时聚合（只保计数，不保留延迟明细）': 'Windows longer than 3 days come from hourly aggregates (counts only, no latency detail)',
  '小时聚合（不保留延迟明细）': 'Hourly aggregate (no latency detail)',
  '小时聚合不保留延迟明细，要看延迟请选 3 天以内': 'Hourly aggregates keep no latency detail; pick 3 days or less to see latency',
};
Object.assign(EN, EN_V0860);

// v0.29.87：证书与域名到期
const EN_V0870 = {
  '证书与域名到期': 'Certificates & domain expiry',
  '证书到期': 'Certificate expiry',
  '立即检查': 'Check now',
  '立刻查一次边缘证书；结果会记住，一键体检也读这份': 'Check the edge certificate now; the result is kept and the health check reads it',
  '域名注册到期（手填）': 'Domain registration expiry (manual)',
  '域名注册到期还没填：Cloudflare 只对托管在它这里的域名给到期日，这块要手填一次 → ': 'Domain expiry not set yet: Cloudflare only reports it for domains registered with them — fill it in once under ',
  '域名到期': 'Domain expiry',
  '到期日': 'Expires',
  '剩余': 'Left',
  '到期没续费会被注册商删掉，DNS 与隧道一起失效；面板每天比对一次，提前 30 天提醒': 'If it lapses the registrar deletes it and DNS plus the tunnels die with it; the panel checks daily and warns 30 days ahead',
  'Cloudflare 只对「域名也托管在 Cloudflare」的 zone 返回注册到期日；这个 zone 的域名注册在别家（registrar 接口返回空、公开 RDAP 又限流），所以这里手填一次，填完管一年。': 'Cloudflare only returns a registration expiry for zones whose domain is registered there too; this domain is registered elsewhere (empty registrar API, rate-limited public RDAP), so fill it in once here — it holds for a year.',
  '还没填域名。填了到期日，面板每天比对一次，提前 30 天提醒。': 'No domains yet. Add an expiry date and the panel compares daily, warning 30 days ahead.',
  '＋ 加一个域名': '+ Add a domain',
  '试自动查': 'Try auto-detect',
  '先问 Cloudflare，再试公开 RDAP；都查不到就得手填': 'Asks Cloudflare first, then public RDAP; fill it in manually if both fail',
  '先填域名再试': 'Fill in the domain first',
  '正在查 ': 'Looking up ',
  '查到了（': 'Found (',
  '），记着点保存': '), remember to save',
  '查不到，请手填': 'Not found — please fill it in manually',
  '查不到：': 'Lookup failed: ',
  '证书快到期': 'Certificate expiring soon',
  '域名快到期': 'Domain expiring soon',
  '域名到期表已保存': 'Domain expiry table saved',
  '保存失败：': 'Save failed: ',
  '个域名': ' domain(s)',
  '未填': 'not set',
  '还没检查过': 'never checked',
  '分钟前检查过': ' min ago',
  '小时前检查过': ' h ago',
  '天前检查过': ' d ago',
  '秒前检查过': ' s ago',
};
Object.assign(EN, EN_V0870);

// v0.29.88：域名到期卡布局修复 + 命名隧道「入口与去向」说明
const EN_V1230 = {
  // 图表卡片底部的小标签是「合计 <b>1094</b> 次」这种分片结构，整句正则命中不了，
  // 只能按文本节点的粒度给短词建条目（translateTree 逐文本节点查字典）。
  '合计': 'sum',
  '峰值': 'peak',
  '次': 'times',
  '次改动': 'changes',
  '区间最低': 'min',
  '/小时': '/h',
  '错误': 'errors',
  '失败': 'failed',
  '当前': 'now',
  '在线': 'online',
  '这段时间没人动过': 'nothing changed in this window',
  '挂载是': 'mounted at',
  '，权限靠': ', permissions via',
  '补上宿主 docker 组 gid；改完要滚动升级一次才生效，不修也不影响其它功能。':
    'Add the host docker group gid and run a rolling upgrade for it to take effect. Nothing else breaks without it.',
  '· 最慢': '· slowest',
  // 审计动作名由后端 actionOf()/auditRecord() 生成中文，前端渲染时过 t()；
  // 这些是最常见的几十条，没覆盖到的会原样显示中文（可接受，属数据）。
  '查看': 'view',
  '登录': 'sign in', '登录成功': 'signed in', '登录失败': 'sign-in failed',
  '登录成功（二次验证）': 'signed in (2FA)', '登录成功（恢复码）': 'signed in (recovery code)',
  '修改代理规则': 'edit routes', '修改全局设置': 'edit settings',
  '修改隧道出口': 'edit tunnel', '新建隧道出口': 'add tunnel', '删除隧道出口': 'delete tunnel',
  '启停隧道出口': 'toggle tunnel', '启动全部出口': 'start all tunnels', '停止全部出口': 'stop all tunnels',
  '一键新建出口': 'quick-create tunnel',
  '新建一次性分享': 'add share', '删除分享链接': 'delete share',
  '清除边缘缓存': 'purge edge cache', '预热边缘缓存': 'warm edge cache',
  '回滚配置': 'rollback config', '导入配置': 'import config', '按声明应用配置': 'apply declared config',
  '保存配置快照': 'save config snapshot',
  '新建 DNS 记录': 'add DNS record', '删除 DNS 记录': 'delete DNS record',
  '云端建隧道': 'create tunnel in cloud', '云端删隧道': 'delete tunnel in cloud',
  '加公共主机名': 'add public hostname', '删公共主机名': 'delete public hostname',
  '面板登录口令/账号变更': 'change panel password/user',
  '改面板口令并踢掉所有会话': 'change panel password (sessions revoked)',
  '只读账号变更': 'change readonly account', '运维账号变更': 'change operator account',
  '二次验证设置变更': 'change 2FA settings', '开启二次验证': 'enable 2FA',
  '踢掉其它会话': 'revoke other sessions', '踢掉登录会话': 'revoke session',
  '退出全部会话': 'sign out everywhere', '退出全部登录会话': 'sign out all sessions',
  '发测试通知': 'send test notification', '重发通知': 'resend notification',
  '链路自测': 'link self-test', '本机回环测速': 'loopback speed test',
  '测上游可达性': 'probe upstream', 'WebSocket 自测': 'WebSocket self-test',
  '接收外部告警回调': 'receive alert callback', '会话来源 IP 变更': 'session IP changed',
  '保存域名到期表': 'save domain expiry table', '关闭维护模式': 'turn maintenance off',
  '新建面板用户': 'add panel user', '删除面板用户': 'delete panel user',
  '修改用户权限': 'change user permissions', '重置用户密码': 'reset user password',
  '停用用户': 'disable user',
  '跳过首次配置向导': 'skip setup wizard', '重新打开首次配置向导': 'reopen setup wizard',
  '创建 API 令牌': 'create API token', '吊销 API 令牌': 'revoke API token',
  // 设置页补充
  '密钥': 'Secret',
  '字母数字与 . _ - @，1–40 位': 'Letters, digits and . _ - @, 1–40 chars',
  '至少 6 位': 'At least 6 characters',
  'TOTP 二维码': 'TOTP QR code',
  '192.168.0.108 或 nas.local': '192.168.0.108 or nas.local',
  'curl -sI https://<域名>': 'curl -sI https://<domain>',
  '填好上面三项点「生成链接」，会得到一个带 token 的临时地址。到期会自动从 Caddy 摘掉，不用手动删。':
    'Fill in the three fields above and click "Create link" to get a temporary token URL. It is removed from Caddy automatically when it expires — no need to delete it yourself.',
  '/api/v1（留空不重写）': '/api/v1 (leave empty for no rewrite)',
  '下钻：最近 2xx 的曲线与明细': 'Drill down: recent 2xx curve and details',
  '只显示状态码 ≥500 的请求': 'Show only requests with status ≥ 500',
};

const EN_V0900 = {
  '「试自动查」会依次问 Cloudflare、该后缀的注册局、以及常见注册商的 RDAP，查到就直接填上；都查不到（有些注册商不开放）再手填。': 'Lookup asks Cloudflare, then the registry for that TLD, then common registrars over RDAP; if it finds the date it fills it in, otherwise type it by hand (some registrars do not publish RDAP).',
  '边缘缓存还没预热过，第一个访客要等资源从源站拉一遍。点「立即预热」跑一次就好（十几秒）。': 'The edge cache has never been warmed, so the first visitor waits for assets to come from the origin. Hit "Warm now" once (about ten seconds).',
  '面板换过版本：边缘缓存里还是上一版的资源，首个访客会慢一点。点「立即预热」把新资源准备好（十几秒），预热完这条提示会自动消失。': 'The panel was upgraded: the edge cache still holds the previous build, so the first visitor is slower. Hit "Warm now" to fetch the new assets (about ten seconds); this notice disappears once it finishes.',
  '预热没成功': 'Warming failed',
  '上次预热有 ': 'Last warm had ',
  ' 个没成功（': ' failures (',
  '立即预热': 'Warm now',
};
Object.assign(EN, EN_V0900);

const EN_V0890 = {
  '先问 Cloudflare，再按 IANA 找注册局和注册商的 RDAP；都查不到就只能手填': 'Asks Cloudflare first, then the registry/registrar RDAP from the IANA bootstrap; if neither answers, fill it in by hand',
  '自动查没查到': 'Lookup found nothing',
  '，请直接手填到期日': ', fill the expiry date in by hand',
};
Object.assign(EN, EN_V0890);

const EN_V0880 = {
  '保存域名表': 'Save domain list',
  '这张卡单独保存（下面的「保存域名表」），和底部「保存设置」不是一回事。': 'This card saves on its own (the "Save domain list" button) — it is not covered by "Save settings" at the bottom.',
  '入口与去向': 'Entry & routing',
  '留空 = 这条不参与提醒': 'Empty = not watched',
  '有域名没填到期日': 'A domain has no expiry date',
  '先问 Cloudflare，再试公开 RDAP；都查不到就只能手填': 'Ask Cloudflare first, then public RDAP; if neither works, fill it in by hand',
  '查不到自动到期日（Cloudflare 只报注册在它家的域名，公开 RDAP 对 spaceship 这类注册商不放行）→ 直接手填到期日': 'Could not look up the expiry date (Cloudflare only reports domains registered with them; public RDAP blocks registrars like spaceship) — fill it in by hand',
  '命名隧道的入口由 Cloudflare 决定（隧道 → 公共主机名，Service 指向本机 Caddy ': 'A named tunnel\'s entry is decided by Cloudflare (tunnel → public hostname, Service pointing at the local Caddy ',
  '）；进了 Caddy 之后由本页下面的': '); once the request reaches Caddy, the ',
  '按域名/路径决定去向，所以这里没有可填的上游地址。': ' section below routes it by host/path, so there is no upstream to fill in here.',
};
Object.assign(EN, EN_V0880);

const EN_V0950 = {
  '当前密码（改口令时验证）': 'Current password (verified when changing it)',
  '新密码（至少 8 位，不能是纯数字或常见弱口令）': 'New password (8+ characters, not all digits, not a common weak password)',
  '清空用户名会让任何人直接打开这个面板，所以要点两次确认。改口令会踢掉所有已登录设备。': 'Clearing the username lets anyone open this panel, so it asks twice. Changing the password signs every device out.',
  '要求管理员必须开启二次验证（勾上之后，管理员没开 TOTP 前只能看不能改，先去把 TOTP 开起来）': 'Require admins to enable two-factor auth (until they do, admins can read but not change things)',
};
Object.assign(EN, EN_V0950);

const EN_V0960 = {
  '勾上「记住这台设备」= 这台设备 30 天免密；不勾 = 7 天，且 12 小时不动会自动失效。随时可在「设置 → 登录会话」里查看并踢掉其它设备。': 'Ticking "remember this device" keeps this device signed in for 30 days; unticked = 7 days, and it expires after 12 hours of inactivity. You can review and revoke other devices under Settings → Sessions.',
  '（先点下面的「生成二维码」把 TOTP 开起来，这个开关才能打开）': '(Click "Generate QR code" below to set up TOTP first — only then can this switch be turned on)',
  '清空用户名会让任何人直接打开这个面板，所以要点两次确认。改口令会踢掉所有已登录设备。这张卡点下面的「更新登录方式」才保存，和页面底部那个「保存设置」不是一回事。': 'Clearing the username lets anyone open this panel, so it asks twice. Changing the password signs every device out. This card saves with "Update sign-in" below; the "Save settings" button at the bottom of the page does not apply to it.',
};
Object.assign(EN, EN_V0960);

const EN_V1000 = {
  '地址 / chat_id': 'Address / chat_id',
  '密钥 / Token': 'Secret / Token',
};
Object.assign(EN, EN_V1000);

// 备份列表里的「为什么存了这一份」标签
const EN_V1160 = {
  '改了用户': 'Changed users',
  '应用配置即代码': 'Applied config-as-code',
  '槽位对齐': 'Slot alignment',
  '预热记录': 'Cache prewarm record',
  '首次配置向导': 'Setup wizard',
  '迁移密钥': 'Migrated secrets',
  '静音告警': 'Muted alert',
  '取消静音': 'Unmuted alert',
  '改告警回调令牌': 'Changed alert hook token',
  '异地备份设置': 'Remote backup settings',
  '换了异地备份密钥': 'Rotated remote backup key',
  '异地备份运行': 'Remote backup run',
  '切换异地备份自动': 'Toggled remote backup auto',
  '新建分享': 'Created share',
  '删除分享': 'Deleted share',
  '新建 API 令牌': 'Created API token',
  '改 API 令牌': 'Updated API token',
  '删除 API 令牌': 'Deleted API token',
  '新增出口': 'Added tunnel',
  '删除出口': 'Deleted tunnel',
  '新增隧道': 'Added tunnel',
  '新建快速隧道': 'Created quick tunnel',
  '生成二次验证': 'Started 2FA setup',
  '开启二次验证': 'Enable two-factor',
  '关闭二次验证': 'Disable two-factor',
  '重置恢复码': 'Regenerated recovery codes',
};
Object.assign(EN, EN_V1160);
Object.assign(EN, EN_V1230);

// ===== v0.29.117 英文覆盖补齐：英文界面里仍然显示中文的固定文案 =====
const EN_V1170 = {
  '(未登录)': '(not signed in)',
  '任意主机': 'any host',
  '体检留痕': 'check history',
  '体检范围': 'check scope',
  '作用范围': 'scope',
  '大小': 'size',
  '容器': 'container',
  '延迟': 'latency',
  '日志': 'logs',
  '次数': 'count',
  '最后一次': 'last',
  '未配置': 'not configured',
  '已配置': 'configured',
  '构建时间': 'built at',
  '冷却中': 'cooling down',
  '发送失败': 'send failed',
  '加规则': 'add rule',
  '复制地址': 'copy URL',
  '复制成新出口': 'duplicate as exit',
  '复制这条规则': 'duplicate rule',
  '显示条数': 'rows shown',
  '历史采样': 'history samples',
  '无可用端口': 'no free port',
  '被拦下': 'blocked',
  '禁用这条规则': 'disable this rule',
  '拖动排序': 'drag to reorder',
  '登录成功': 'login ok',
  '最近若干次体检的结果': 'results of recent checks',
  '更早的体检记录已被丢弃': 'older checks were dropped',
  '最热的面板路径': 'busiest panel paths',
  '最后一次下发失败': 'last push failed',
  '本机回环操作可留空': 'leave empty for loopback operations',
  '比如：值班同学': 'e.g. on-call engineer',
  '例如：飞书群': 'e.g. Feishu group',
  '留空自动生成': 'auto-generated when empty',
  '清空这条通道的密钥': 'clear this channel secret',
  '指定的通道不存在或已停用': 'channel not found or disabled',
  '按动作筛选审计日志': 'filter audit log by action',
  '只看失败的记录（登录失败、跨站拦截、口令错误等）': 'failed records only (logins, CSRF, wrong password, etc.)',
  '勾选这条规则，配合上方批量操作': 'select this rule for the bulk actions above',
  '按住拖动可以调整顺序（顺序就是优先级：上面的先命中）': 'drag to reorder (order is priority: the top one matches first)',
  '展开 / 收起这条规则的详细设置': 'expand / collapse this rule details',
  '删除这条出口（会第二次确认）': 'delete this exit (asks for confirmation)',
  '建一条代理规则': 'create a proxy rule',
  '建一条隧道出口': 'create a tunnel exit',
  '建议上游': 'suggested upstream',
  '测上游 / 复制 / 导出': 'test upstream / copy / export',
  '点右侧按钮生成/查看': 'use the button on the right to generate or view',
  '滚动到这里自动加载 Grafana': 'Grafana loads when you scroll here',
  '滚动到这里会自动加载 Grafana，第一次会慢一点。': 'Grafana loads when you scroll here; the first load is slower.',
  '柱状图只在主实例有，这里看到的是快照': 'Bars exist only on the primary instance; this is a snapshot',
  '没有启用任何通知通道': 'no notification channel is enabled',
  '当前没有告警 —— 这是好事，Prometheus 里的规则都还绿着。': 'No alerts — which is good; all Prometheus rules are green.',
  'Caddy 配置下发失败': 'Caddy config push failed',
  '只读备份实例': 'read-only standby',
  '只读备份实例不下发配置': 'standby does not push config',
  '只读备份实例（出口由主实例承载）': 'read-only standby (exits are served by the primary)',
  '只读账号不能修改配置': 'read-only account cannot modify config',
  'Prometheus 抓取用的指标端点（免登录）': 'Metrics endpoint for Prometheus (no login required)',
  'README 里用的状态徽章（SVG）': 'Status badge for README (SVG)',
  'Bark 推送地址': 'Bark push URL',
  'Telegram 机器人': 'Telegram bot',
  '已保存过 token；不改就留空': 'token already saved; leave empty to keep it',
  '粘贴 token（已保存过就留空不改）': 'paste token (leave empty to keep the saved one)',
  '先问 Cloudflare，再按 IANA 找注册局和注册商的 RDAP；都查不到就只能手填': 'Asks Cloudflare first, then the registry/registrar RDAP from the IANA bootstrap; if neither answers, fill it in by hand',
  '本机回环（Prometheus 抓 /metrics 走这条）': 'Loopback (Prometheus scrapes /metrics through this)',
  '点「载入当前声明」把现在的配置取出来，改完再点「预览差异」': 'Click Load current to pull the live config, edit it, then click Preview diff',
};
Object.assign(EN, EN_V1170);

// ===== v0.29.117 英文覆盖补齐（第二批）=====
const EN_V1320 = {
  '＋ 添加域名': '+ Add domain',
  '添加域名': 'Add domain',
  '子域名': 'Subdomain',
  '自动建 DNS、加隧道、建规则，一步到位': 'Sets up DNS, tunnel ingress and the route in one go',
  '上游是自签证书（跳过证书校验）': 'Upstream uses a self-signed certificate (skip verification)',
  '隧道出口': 'Tunnels',
  '没有命名隧道': 'No named tunnel',
  '子域名不能为空': 'Subdomain is required',
  '上游地址不能为空': 'Upstream is required',
  '创建中…': 'Creating…',
  '创建': 'Create',
  '取消': 'Cancel',
  '填子域名和上游，点创建会自动建 DNS、加入隧道、建好代理规则。': 'Fill in a subdomain and an upstream; creating will set up DNS, add it to the tunnel and create the route.',
  '将创建 ': 'Will create ',
  '已创建 ': 'Created ',
  '上游地址': 'Upstream URL',
  '规则列表还有未保存的改动，重新加载会丢掉它们。继续？': 'The rule list has unsaved changes; reloading discards them. Continue?',
};
Object.assign(EN, EN_V1320);
const EN_V1171 = {
  '重试': 'retry',
  '计划': 'plan',
  '踢掉': 'kick',
  '重发': 'resend',
  '立即预热': 'Warm now',
  '请求方法': 'request method',
  '改了设置': 'changed settings',
  '面板请求': 'panel requests',
  '公网能访问': 'publicly reachable',
  '要模拟的路径': 'path to simulate',
  '面板通知测试': 'panel notification test',
  '当前没有出口在线': 'no exit is online right now',
  '面板自检恢复正常': 'panel self-check recovered',
  '还没有回滚记录。': 'No rollbacks yet.',
  '读不到 Docker': 'Cannot reach Docker',
  '下钻：这个域名的曲线与明细': 'Drill down: charts and details for this host',
  '钉钉机器人 Webhook': 'DingTalk bot webhook',
  '飞书机器人 Webhook': 'Feishu bot webhook',
  '每分钟处理面板排队的一次性运维请求': 'Processes queued one-off panel operations every minute',
  '当前的 chat_id（可直接改）': 'current chat_id (editable)',
  '重启 / 启动 / 停止 / 二维码…': 'restart / start / stop / QR code…',
  '还没有私钥：把目标机登录用的私钥粘进来': 'No key yet: paste the private key used to log in to the target',
  '跳到规则页定位这条规则（路径 /s/*）': 'Jump to the rules page and locate this rule (path /s/*)',
  '下钻：这条规则的流量曲线、Top 路径和最近请求': 'Drill down: traffic chart, top paths and recent requests for this rule',
  '启动后 cloudflared 异常退出并自动重连的次数；持续增长说明网络或 token 有问题': 'How many times cloudflared exited abnormally and reconnected after start; steady growth means a network or token problem',
  '容器里没有 /var/run/docker.sock —— docker-compose.yml 的 panel 服务缺一行只读挂载': 'No /var/run/docker.sock inside the container — the panel service in docker-compose.yml is missing the read-only mount',
  '没有找到 cf-tunnel-panel 的版本镜像': 'No versioned cf-tunnel-panel image found',
};
Object.assign(EN, EN_V1171);

const EN_V1310 = {
  '上游是自签证书（跳过证书校验）': 'Upstream uses a self-signed certificate (skip verification)',
};
Object.assign(EN, EN_V1310);

const EN_V1330 = {
  '域名映射': 'Domains',
  '一行 = 一个域名指向一个服务；没登记过域名的访问一律 404': 'One row = one domain pointing at one service. Anything without a registered domain gets a 404.',
  '域名列表': 'Domains',
  '搜域名 / 上游 / 名字': 'Search domain / upstream / name',
  '内部': 'internal',
  '内部用途，删了 Prometheus 会抓不到指标': 'Internal use — deleting this breaks Prometheus scraping',
  '打开': 'Open',
};
Object.assign(EN, EN_V1330);

const EN_V1350 = {
  '未绑定隧道': 'No tunnel',
  '按域名直接匹配，从任一出口进来的请求都生效': 'Matched by hostname alone — works no matter which tunnel the request arrived through',
  '未启动': 'stopped',
  '未知': 'unknown',
};
Object.assign(EN, EN_V1350);


// v0.29.144：英文覆盖补齐（命令面板说明 / 域名映射按钮 / 模拟匹配提示 / Alertmanager 同步）
const EN_V1440 = {
  '按钮都在命令面板里：新建出口 / 新建规则 / 一次性分享 / 访问统计 / 维护模式 / 备份 / 指标': 'All of these live in the command palette: new exit / new route / one-off share / access stats / maintenance / backup / metrics',
  '保存映射': 'Save routes',
  '导入': 'Import',
  '不改配置，先看这个域名会被哪条规则接住': 'No changes made — see which route catches this domain',
  '同步到 Alertmanager': 'Sync to Alertmanager',
  '复制全部': 'Copy all',
  '全是重复的，没有导入': 'All duplicates — nothing imported',
  '已导入，跳过了重复的': 'Imported; duplicates skipped',
};
Object.assign(EN, EN_V1440);

// v0.29.149：监控页「前端异常」卡片
const EN_V1490 = {
  '前端异常': 'Frontend errors',
  '浏览器里报的错（脚本崩溃、资源加载失败、未处理的 Promise）。面板接住后脱敏落 data/logs/client-errors.log': 'Errors reported by the browser (script crashes, failed assets, unhandled promises). They are scrubbed and written to data/logs/client-errors.log',
  '消息': 'Message',
  '页面': 'Page',
  '来源': 'Source',
  '堆栈': 'Stack',
  '最近没有前端异常': 'No frontend errors recently',
};
Object.assign(EN, EN_V1490);

// v0.29.172：新建出口 · 命名隧道 token 输入（改文本框 + 前端校验 + 引导去一键新建出口）
const EN_V1720 = {
  '命名隧道要用 Cloudflare 里已经存在的隧道 token（不是 Tunnel ID）；这里只挂本机连接器，不会替你建新隧道。还没有隧道？': 'A named tunnel needs the token of an existing Cloudflare tunnel (not the Tunnel ID); this only attaches a local connector, it does not create a tunnel. No tunnel yet?',
  '去「一键新建出口」自动建一条 →': 'Use "Create exit in one step" to create one →',
  '命名隧道需要填 Tunnel Token': 'A named tunnel needs a Tunnel Token',
  '这看起来不是隧道 token：应是以 eyJ 开头的 184 位长串（现在只有 ': 'This does not look like a tunnel token: it should be a 184-char string starting with eyJ (got ',
  ' 位）。在 Cloudflare → 网络 → Tunnels → 该隧道 → 配置 里复制 --token 后面那一串': ' chars). Copy the string after --token in Cloudflare → Networks → Tunnels → that tunnel → Configure',
  'token 解出来缺 a / t / s 字段，不像是 Cloudflare 隧道 token': 'The decoded token has no a/t/s fields — not a Cloudflare tunnel token',
  'token 解析失败：不是合法的 base64 JSON（可能复制时断了）': 'Cannot parse the token: not valid base64 JSON (copy may be truncated)',
  '✓ 格式正确：将接入隧道 ': '✓ Valid: will attach to tunnel ',
  '（账户 ': ' (account ',
  '，已从粘贴内容里自动提取': ', extracted from the pasted text',
};
Object.assign(EN, EN_V1720);

// v0.29.173：概览精简 / 规则分组口径说明
const EN_V1730 = {
  '路由（前 3 条预览）': 'Routes (top 3 preview)',
  '域名 + 路径 → 上游，越靠上越先匹配；完整列表在「代理规则」页': 'Host + path → upstream; the higher, the earlier it matches. Full list on the Proxy rules page',
  '查看全部规则 →': 'View all rules →',
  '按优先级只列前 3 条': 'Only the top 3 by priority are listed',
  '按域名归属 · 规则本身是全局的': 'Grouped by hostname · the rule itself is global',
};
Object.assign(EN, EN_V1730);


// v0.29.177 IP 封禁看板
Object.assign(EN, {
  "IP 封禁看板": "IP Ban Board",
  "当前生效的全局 IP 黑名单（所有域名与出口统一拦截）": "Active global IP blocklist (applies to all domains and exits)",
  "输入 IP 或 CIDR（如 1.2.3.4）": "Enter IP or CIDR (e.g. 1.2.3.4)",
  "封禁 IP": "Ban IP",
  "当前没有封禁任何 IP": "No IPs are currently banned",
  "自动封禁当前已关闭（仅手动封禁生效）": "Auto-ban is off (manual bans only)",
  "IP / CIDR": "IP / CIDR",
  "封禁方式": "Ban type",
  "封禁与解封时间": "Ban & unban time",
  "近 24h 请求": "Requests (24h)",
  "手动添加 · 不自动解封": "Manual · never expires",
  "24h 内无请求": "No requests in 24h",
  "当前没有封禁任何 IP —— 可在上方直接添加，或在下方「可疑访问」里一键封禁": "No IPs banned — add above, or use one-click ban in Suspicious access below"
});

module.exports = { COOKIE, LANGS, EN, langOf, t, clientDict };
