'use strict';
/**
 * Caddy 配置生成（分流规则、维护页）
 * 从 src/server.js 按职责拆出（v0.9.0），仅做搬运，行为不变。
 */

const http=require('http'); const https=require('https');

const path=require('path');
const net=require('net');
 const bcrypt=require('bcryptjs');

const { CLOUDFLARE_DEFAULT_RANGES, LB_POLICIES } = require('./paths');

// admin 监听地跟着 CADDY_ADMIN 走（默认 20190，非常用端口），否则每次下发配置都会把 Caddy 拉回硬编码的 2019
let ADMIN_PORT = '20190';
let ADMIN_LISTEN = '127.0.0.1:20190';
try {
  const _a = new URL(require('./paths').CADDY_ADMIN);
  ADMIN_PORT = _a.port || '20190';
  ADMIN_LISTEN = `${_a.hostname}:${ADMIN_PORT}`;
} catch {}
const { log, parseCidrs, parseHeaderLines, parseUpstream } = require('./util');
const _state = require('./state');
const state = _state.stateProxy;
const { runtimes, tunnelById } = require('./registry');

// 限流桶的键：按真实访客 IP 分桶。经 Cloudflare 隧道时 caddy 的对端是 cloudflared
// （127.0.0.1），{remote_host} 会让所有客户端挤进同一个桶（成了全局限速）；真实 IP 在
// CF-Connecting-IP 里（与 X-Real-IP 同源，见 buildRouteHandlers）。Caddy 没有 client_ip
// 占位符，只能用请求头占位符；直连（没有该头）时为空串，仍共用一个桶。
const RL_KEY = '{http.request.header.CF-Connecting-IP}';

// ---- 面板自身的多槽位（滚动升级） -------------------------------------------
// 面板路由的上游是 127.0.0.1:8090 这类回环地址时，如果配置了 PANEL_SLOT_PEERS
// （例如 "8091"），就把它展开成「所有槽位 + 主动健康检查」：
//   - 老实例活着 → 一律走它（lb_policy: first，顺序固定，行为可预测）
//   - 老实例挂掉 → Caddy 探活失败自动跳过，流量落到新实例，不需要人工切
const PANEL_SLOT_RE = /^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost):(\d+)\/?$/i;


/**
 * 同机另一个槽位是否在监听：滚动升级期间两台并存，平时另一台是停着的。
 * 停着的时候不要下发主动健康检查 —— 每 2 秒一次的探测失败会在 Caddy 日志里堆出
 * 十几万行/天（实测占日志 99.85%），却一个字节的有用信息都不带；而且日志文件被这些
 * 噪音填满后，Caddy 轮转得更快，流量趋势图能覆盖的时间窗口也跟着缩水。
 * 探测结果异步刷新、同步读取：没探到之前一律当作「在线」，保持原有行为。
 */
const SELF_PORT = String(process.env.PORT || 8090);
const _peerLive = new Map();
let _peerTimer = null;
function probePort(port, timeout = 150) {
  const num = Number(port);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return Promise.resolve(false);
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: num });
    const done = (v) => { try { sock.destroy(); } catch { /* ignore */ } resolve(v); };
    sock.setTimeout(timeout, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}
async function refreshPeerLiveness() {
  for (const port of panelSlots()) {
    const key = String(port);
    if (key === SELF_PORT) { _peerLive.set(key, true); continue; }
    const ok = await probePort(port);
    if (_peerLive.get(key) === true && ok === false) log('info', `同机槽位 ${key} 已下线，停止对它的健康检查`);
    if (_peerLive.get(key) === false && ok === true) log('info', `同机槽位 ${key} 已上线，恢复双上游负载均衡`);
    _peerLive.set(key, ok);
  }
}
function startPeerWatch() {
  if (_peerTimer) return;
  refreshPeerLiveness().catch(() => {});
  _peerTimer = setInterval(() => { refreshPeerLiveness().catch(() => {}); }, 3000);
  if (_peerTimer.unref) _peerTimer.unref();
}
function peerLive(port) {
  const v = _peerLive.get(String(port));
  return v === undefined ? true : v;
}

function panelSlots() {
  const self = String(process.env.PORT || 8090);
  const peers = String(process.env.PANEL_SLOT_PEERS || '')
    .split(',').map((x) => x.trim()).filter(Boolean);
  return [...new Set([self, ...peers])];
}

function expandPanelSlots(upstream) {
  const m = String(upstream || '').match(PANEL_SLOT_RE);
  if (!m) return null;
  const slots = panelSlots();
  if (slots.length < 2 || !slots.includes(m[1])) return null;
  return slots.map((port) => `127.0.0.1:${port}`);
}

// 把用户填的「前缀」按字面转成正则（只转义正则特殊字符，保留路径语义）
function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildRouteHandlers(r) {
  const handle = [];

  // 0) 规则级限流（需要带 caddy-ratelimit 的自定义镜像：CADDY_RATELIMIT=1，否则不写进配置）
  //    rate_limit 插件没有 burst 字段，burst 先存着不用；events 按 rps 生成，窗口 1s，按来源 IP 计数
  const rl = r.rateLimit || {};
  if (rl.enabled && Number(rl.rps) > 0) {
    if (process.env.CADDY_RATELIMIT === '1') {
      handle.push({
        handler: 'rate_limit',
        rate_limits: {
          rule: {
            key: RL_KEY,
            max_events: Math.max(1, Math.round(Number(rl.rps))),
            window: '1s',
          },
        },
      });
    } else if (!global.__rlRuleWarned) {
      global.__rlRuleWarned = true;
      log('规则里勾了限流，但当前 Caddy 不带 rate_limit 模块 —— 见 docs/RATELIMIT.md 换自定义镜像并设 CADDY_RATELIMIT=1', 'panel');
    }
  }

  // 1) 基础认证（口令在保存时已转 bcrypt 哈希）
  if (r.basicAuth && r.basicAuth.user && r.basicAuth.hash) {
    handle.push({
      handler: 'authentication',
      providers: {
        http_basic: {
          hash: { algorithm: 'bcrypt' },
          accounts: [{ username: r.basicAuth.user, password: r.basicAuth.hash }],
        },
      },
    });
  }

  // 2) 路径重写（前缀替换：from=/api/v1、to=/v2 时，/api/v1/users -> /v2/users）
  const rw = r.rewrite || {};
  const rwFrom = String(rw.from || '').trim();
  const rwTo = String(rw.to || '').trim();
  if (rwFrom && rwTo) {
    handle.push({ handler: 'rewrite', uri: rwTo.replace(/\/+$/, '') + '{http.regexp.rw.1}' });
  }

  // 3) 剥离路径前缀（与路径重写二选一：重写开启时跳过，避免二次改 URI）
  if (r.strip && r.path && !(rwFrom && rwTo)) {
    const prefix = r.path.replace(/\*+$/, '').replace(/\/+$/, '');
    if (prefix) handle.push({ handler: 'rewrite', strip_path_prefix: prefix });
  }

  // 4) 反向代理
  const main = parseUpstream(r.upstream);
  const slotUps = expandPanelSlots(r.upstream);
  // 只把在监听的槽位写进上游：停着的那一色留着只会让每个请求先吃一次 connect refused
  const liveUps = slotUps ? slotUps.filter((u) => peerLive(String(u).split(':').pop())) : null;
  const useUps = liveUps && liveUps.length ? liveUps : null;
  const upstreams = useUps ? useUps.map((dial) => ({ dial })) : [{ dial: main.dial }];
  if (r.backupUpstream) upstreams.push({ dial: parseUpstream(r.backupUpstream).dial });

  const proxy = { handler: 'reverse_proxy', upstreams };
  const transport = { protocol: 'http' };
  // 上游是 https 时的 TLS 行为：默认走系统根证书校验；规则勾了「跳过上游证书校验」才写
  // insecure_skip_verify（自签上游如群晖 DSM 才需要，不能当默认，否则等于对所有上游关校验）
  if (main.scheme === 'https') transport.tls = r.insecureSkipVerify ? { insecure_skip_verify: true } : {};
  if (r.timeoutSec > 0) transport.response_header_timeout = r.timeoutSec * 1e9;
  proxy.transport = transport;
  if (r.timeoutSec > 0) proxy.flush_interval = 0;

  if (useUps) {
    // 面板槽位：优先第一个（老实例），它不健康时自动跳过 → 滚动升级不需要人工切流量
    // 用 round_robin 而不是 first：两台都健康时轮询（滚动升级期间短暂并存，代码版本可能不同但
    // 共享同一份 data/，行为一致）；一台挂掉时健康检查把它剔除，且重试会立刻落到另一台上 ——
    // 用 first 会在「老实例刚停、健康检查还没标记不健康」那段窗口里反复重试同一台死上游，
    // 实测表现为 3~5 秒的 502。
    proxy.load_balancing = { selection_policy: { policy: 'round_robin' }, try_duration: 3e9, try_interval: 250e6 };
    // 只有两台都在监听时才需要健康检查：单槽位时没有可切换的对象，检查只会刷日志。
    // 探针必须是 /api/slot-health 而不是 /healthz：备份实例进程健康、/healthz 也回 200，
    // 用它当判据会让轮询永远分一半流量给只读实例（写操作 409、页面看到 standby 视图）。
    // slot-health 对 standby 回 503，Caddy 会把它从上游池摘掉；它接管成 leader 后自动回 200 再加回。
    if (useUps.length > 1) {
      proxy.health_checks = {
        active: { uri: '/api/slot-health', interval: '2s', timeout: '1s', fails: 2, passes: 1 },
      };
    }
    // 不要写 fail_duration / max_fails：Caddy 2.11.9 的 reverse_proxy 不认这个字段
    // （会 400 unknown field "fail_duration"，整份配置下发失败）。被动健康检查交给默认值。
  } else if (upstreams.length > 1) {
    // 注意：Caddy v2.11 起字段名是 selection_policy（老写法 selection 会 400 unknown field）
    proxy.load_balancing = {
      selection_policy: { policy: LB_POLICIES.includes(r.lbPolicy) ? r.lbPolicy : 'round_robin' },
      try_duration: (r.lbTryDuration > 0 ? r.lbTryDuration : 10) * 1e9,
      try_interval: 500e6,
    };
  }

  const reqSet = Object.assign(
    {
      'X-Forwarded-Host': ['{http.request.host}'],
      // 真实访客 IP 只在 Cloudflare 写的 CF-Connecting-IP 里。经隧道进来时 caddy 的
      // 对端是 cloudflared（127.0.0.1），{http.request.remote.host} 永远是它 —— 上游
      // 拿到的 X-Real-IP 全是 127.0.0.1，登录限流/审计都挤进同一个桶（实测线上：
      // wb-proxy 的「10 分钟被拒 33 次」整批记在 127.0.0.1 名下）。
      // 注意 Caddy 没有 client_ip 占位符（{http.request.client_ip} 会原样输出），只能用
      // 请求头占位符。直连（没有该头）时为空，上游会退回去看对端地址。
      'X-Real-IP': ['{http.request.header.CF-Connecting-IP}'],
      'X-Panel-Route': [r.name || r.id],
    },
    parseHeaderLines(r.headersReq),
  );
  proxy.headers = { request: { set: reqSet } };
  const resSet = parseHeaderLines(r.headersRes);
  if (Object.keys(resSet).length) proxy.headers.response = { set: resSet };

  handle.push(proxy);
  return handle;
}

// 某个出口对外的域名：命名隧道取配置里的 publicHostname，快速隧道取运行时拿到的 trycloudflare 域名
function tunnelHostOf(id) {
  const t = tunnelById(id);
  if (!t) return '';
  if (t.mode === 'named') return String(t.publicHostname || '').trim();
  const rt = runtimes.get(id);
  const m = String((rt && rt.url) || '').match(/^https?:\/\/([^/:]+)/i);
  return m ? m[1] : '';
}

function buildMatch(r, forcedHost) {
  const m = {};
  const explicit = String(r.host || '').split(',').map((s) => s.trim()).filter(Boolean);
  const hosts = explicit.length ? explicit : (forcedHost ? [forcedHost] : []);
  if (hosts.length) m.host = hosts;
  const rw = r.rewrite || {};
  const rwFrom = String(rw.from || '').trim();
  if (rwFrom) {
    // 路径重写：match 用 path_regexp 命名捕获，重写时引用 {http.regexp.rw.1}
    const re = '^' + escapeRegex(rwFrom).replace(/\/+$/, '') + '(/.*)?$';
    m.path_regexp = { name: 'rw', pattern: re };
  } else if (r.path) {
    m.path = [r.path.endsWith('*') ? r.path : r.path.replace(/\/+$/, '') + '*'];
  }
  if (r.matchMethod) m.method = String(r.matchMethod).split(',').map((s) => s.trim()).filter(Boolean);
  const cidrs = parseCidrs(r.ipAllow);
  // v0.29.163：经隧道时 Caddy 的 TCP 对端是 127.0.0.1，remote_ip 匹配不到真实访客；
  // 用 client_ip（server.client_ip_headers=CF-Connecting-IP + trusted_proxies 含回环）才准
  if (cidrs.length) m.client_ip = { ranges: cidrs };
  return m;
}

let lastSkipped = [];
function buildCaddyConfig() {
  const routes = [];
  let securityTail = 0;
  lastSkipped = [];

  // ① IP 黑名单：最先匹配，直接 403（连"这里有没有服务"都不暴露）
  let deny = [];
  try { deny = parseCidrs(state.settings.security && state.settings.security.ipDeny); } catch { deny = []; }
  if (deny.length) {
    routes.push({
      match: [{ client_ip: { ranges: deny } }],
      handle: [{
        handler: 'static_response', status_code: 403,
        headers: { 'Content-Type': ['text/plain; charset=utf-8'] }, body: '403 forbidden',
      }],
      terminal: true,
    });
  }

  // ② 限流：只有自定义 Caddy 镜像（带 caddy-ratelimit）时才下发，否则会 load 失败
  const rl = (state.settings.security || {}).rateLimit || {};
  if (rl.enabled && Number(rl.rps) > 0) {
    if (process.env.CADDY_RATELIMIT === '1') {
      routes.push({
        handle: [{
          handler: 'rate_limit',
          rate_limits: {
            global: {
              key: RL_KEY,
              max_events: Math.max(1, Math.round(Number(rl.rps))),
              window: '1s',
            },
          },
        }],
        terminal: false,
      });
    } else if (!global.__rlWarned) {
      global.__rlWarned = true;
      log('已勾选限流，但当前 Caddy 不带 rate_limit 模块 —— 见 docs/RATELIMIT.md 换自定义镜像并设 CADDY_RATELIMIT=1', 'panel');
    }
  }

  // ②b 登录口 IP 白名单（v0.29.167；v0.29.175 提到 loginLimit 前面）：不在名单里的 client_ip 访问这些 path 直接 403
  const la = (state.settings.security || {}).loginAllow || {};
  const laPaths = String(la.paths || '/panel/login').split(',').map((x) => x.trim()).filter(Boolean);
  let laCidrs = [];
  try { laCidrs = parseCidrs(la.ips || ''); } catch { laCidrs = []; }
  if (la.enabled === true && laPaths.length && laCidrs.length) {
    routes.push({
      match: [{ path: laPaths, not: [{ client_ip: { ranges: laCidrs } }] }],
      handle: [{
        handler: 'static_response', status_code: 403,
        headers: { 'Content-Type': ['text/plain; charset=utf-8'] },
        body: '403 forbidden',
      }],
      terminal: true,
    });
  }
  // 放在 loginLimit 之前：非白名单 IP 直接 403（计入 autoBan），不消耗限流桶、也不把请求变成 429 稀释封禁统计。

  // ②c 登录口限速（v0.29.167）：撞库/爆破 /panel/login、/api/login 时按 IP 每分钟限次（同样需要 CADDY_RATELIMIT=1）
  const lg = (state.settings.security || {}).loginLimit || {};
  const lgPaths = String(lg.paths || '/panel/login,/api/login').split(',').map((x) => x.trim()).filter(Boolean);
  if (lg.enabled !== false && Number(lg.perMin) > 0 && lgPaths.length) {
    if (process.env.CADDY_RATELIMIT === '1') {
      routes.push({
        match: [{ path: lgPaths }],
        handle: [{
          handler: 'rate_limit',
          rate_limits: {
            login: {
              key: RL_KEY,
              max_events: Math.max(1, Math.round(Number(lg.perMin))),
              window: '1m',
            },
          },
        }],
        terminal: false,
      });
    } else if (!global.__lgWarned) {
      global.__lgWarned = true;
      log('已勾选登录口限速，但当前 Caddy 不带 rate_limit 模块 —— 见 docs/RATELIMIT.md 换自定义镜像并设 CADDY_RATELIMIT=1', 'panel');
    }
  }

  // ③ 维护模式：整站 503，隧道和出口不用动，关掉即恢复
  const maint = state.settings.maintenance || {};
  if (maint.on) {
    routes.push({
      handle: [{
        handler: 'static_response',
        status_code: 503,
        headers: {
          'Content-Type': ['text/html; charset=utf-8'],
          'Retry-After': [String(Math.max(1, Math.min(86400, Number(maint.retryAfter) || 300)))],
          'Cache-Control': ['no-store'],
        },
        body: maintPage(String(maint.body || '站点正在维护，请稍后再来。')),
      }],
      terminal: true,
    });
  } else {
    securityTail = routes.length; // 分享链接要插在「安全层之后、业务规则之前」
    for (const r of state.routes.filter((x) => x.enabled && x.upstream)) {
      let host = '';
      if (r.tunnelId) {
        host = tunnelHostOf(r.tunnelId);
        if (!host) {
          const t = tunnelById(r.tunnelId);
          lastSkipped.push({ id: r.id, name: r.name, path: r.path, tunnelId: r.tunnelId,
            reason: t ? `出口「${t.name}」还没有公网域名（先启动它）` : '所属出口已被删除' });
          continue;
        }
      }
      routes.push({ match: [buildMatch(r, host)], handle: buildRouteHandlers(r), terminal: true });
    }
  }

  // ③ 一次性分享链接：/s/<token>/… 直通某个上游，到期由 janitor 删除
  const now = Date.now();
  const shareRoutes = [];
  for (const s of (state.shares || []).filter((x) => x && x.token && x.expiresAt > now && x.upstream)) {
    let up = null;
    try { up = parseUpstream(s.upstream); } catch { up = null; }
    if (!up) continue;
    shareRoutes.push({
      match: [{ path: [`/s/${s.token}`, `/s/${s.token}/*`] }],
      handle: [
        { handler: 'rewrite', strip_path_prefix: `/s/${s.token}` },
        { handler: 'reverse_proxy', upstreams: [{ dial: up.dial }] },
      ],
      terminal: true,
    });
  }
  // 分享链接必须排在业务规则前面：否则任何 path=/ 的兜底规则（面板、静态站）会先吃掉 /s/<token>
  if (shareRoutes.length) routes.splice(securityTail, 0, ...shareRoutes);

  routes.push({
    handle: [
      {
        handler: 'static_response',
        status_code: 404,
        headers: { 'Content-Type': ['text/plain; charset=utf-8'] },
        body: String(state.settings.notFoundBody || 'not found'),
      },
    ],
  });

  // 安全响应头：给每条路由前置一个 headers 处理器。
  // - 用「同一路由内前置」而不是新增一条路由，是为了不改 routes 条数（pusher 用 len-1 记 routeCount）
  // - HSTS 只在 https 下生效（浏览器忽略 http 上的 HSTS），内网裸 IP 访问不受影响
  // v0.29.168：除了 HSTS，再补上 nosniff / Referrer-Policy / X-Frame-Options（原来只有 HSTS）。
  // 例外：会被面板 iframe 嵌入的 Grafana（CSP frame-src 里有它）不能带 X-Frame-Options，
  // 不然「监控嵌入」那块直接白板。
  const secBase = {
    'Strict-Transport-Security': ['max-age=15552000'],
    'X-Content-Type-Options': ['nosniff'],
    'Referrer-Policy': ['no-referrer'],
  };
  let gfHost = '';
  try { gfHost = new URL((state.settings.grafana || {}).url || '').hostname; } catch { gfHost = ''; }
  const SEC_RESP = { set: Object.assign({}, secBase, { 'X-Frame-Options': ['SAMEORIGIN'] }) };
  const SEC_RESP_EMBED = { set: secBase };
  for (const r of routes) {
    if (!Array.isArray(r.handle)) continue;
    const hosts = (r.match || []).flatMap((m) => (m && m.host) || []);
    const embed = gfHost && hosts.includes(gfHost);
    r.handle.unshift({ handler: 'headers', response: embed ? SEC_RESP_EMBED : SEC_RESP });
  }

  return {
    // admin 监听地跟着 CADDY_ADMIN 走：默认 20190（非常用端口），换了环境变量这里也跟着换，
    // 否则每次下发配置都会把 Caddy 拉回硬编码的 2019。
    admin: { listen: ADMIN_LISTEN, origins: [CADDY_ADMIN, `http://localhost:${ADMIN_PORT}`] },
    logging: {
      logs: {
        // 两类日志分开写：访问日志进 access.log（面板做「最近请求 / 状态码 / 命中哪条规则」统计），
        // 其它（admin.api、tls、启动信息）进 caddy.log。混写时面板的 healthcheck 每 10 秒
        // 两条 admin.api 会占掉 access.log 三分之一，按 10MB 滚动后真实访问历史跟着缩水，
        // 统计时还要逐行 JSON.parse 再丢掉这些行。
        default: {
          level: 'INFO',
          encoder: { format: 'json' },
          writer: { output: 'file', filename: otherLogPathForCaddy(), roll_size_mb: 5, roll_keep: 2 },
          // 主动健康检查的「status code out of tolerances」是 INFO 级：两槽位都在跑时
          // /api/slot-health 每 2 秒探一次、standby 回 503（本来就该被摘掉），
          // 实测 5.5 小时刷了 18k 行 / 3.6MB，占 caddy.log 88%，把真正有用的日志挤得飞快轮转。
          // 这条噪音按 logger 名删掉（健康检查本身照跑，只是不落盘）。
          exclude: ['http.log.access', 'http.handlers.reverse_proxy.health_checker.active'],
        },
        access: {
          level: 'INFO',
          // 查询串里的凭据要在写盘那一刻就抹掉。alertmanager 的 webhook 走
          // /api/alerts/hook?token=…，一天能写几百条明文 token（2026-12-07 审计实测 549 条），
          // 而 access.log 是可以从面板下载走的 —— 等于凭据跟着日志外泄。
          // filter encoder 只改 JSON 里的 request>uri 一个字段，其余结构不变；
          // 语法在一次性 2.11.9 容器里实测通过（token/key/sig/password 都变成 ***）。
          encoder: {
            format: 'filter',
            wrap: { format: 'json' },
            fields: {
              // 语法以 caddy adapt 的输出为准：需要显式写 filter 模块名，参数是 regexp + value，
              // 不是 pattern/replacement（写成后者会 POST /load 400：module name not specified）。
              'request>uri': {
                filter: 'regexp',
                regexp: '(token|key|secret|password|passwd|sig|sign|api_key|access_token)=[^&]*',
                value: '${1}=***',
              },
            },
          },
          // 单个 100MB、留 3 个旧档 → 上限 400MB（当前只占 2%）。Caddy 的 file writer 只认 roll_size_mb / roll_keep，
          // 不认 roll_keep_for（2.11.9 实测 unknown field，加了会 POST /load 400），所以只能靠这两个旋钮。
          // 按现在 4~5 MB/天 的写入量，这个配置能回溯 60 天以上；高峰 15 MB/天 时也有 26 天。
          writer: { output: 'file', filename: accessLogPathForCaddy(), roll_size_mb: 100, roll_keep: 3 },
          include: ['http.log.access'],
        },
      },
    },
    apps: {
      http: {
        servers: {
          main: {
            listen: [state.settings.caddyListen || ':8080'],
            automatic_https: { disable: true },
            // v0.29.120：不设超时 = 慢客户端/半开连接能一直占着（Caddy 默认无限制）。
            // ⚠️ 字段是**扁平的** read_timeout / idle_timeout，不是 Caddyfile 里那个 timeouts 子块
            //    （照抄 Caddyfile 的 `timeouts: {...}` 会得到 "unknown field timeouts" 起不来，
            //      而 `caddy validate` 竟然会放过它 —— 必须用 caddy run 验）。
            // 不设 write_timeout：写超时会掐断 /api/logs/stream 这类 SSE 长连接。
            read_timeout: 30000000000,
            idle_timeout: 120000000000,
            logs: {}, // 打开 access log（写进上面 include http.log.access 的 access logger）
            // 流量经 Cloudflare 隧道进来时，TCP 对端是 cloudflared/边缘节点，
            // 真实访客 IP 在 CF-Connecting-IP 里。不配这两项，IP 白名单/黑名单
            // 会把所有人当成同一个 IP（127.0.0.1 或某个边缘地址）。
            trusted_proxies: { source: 'static', ranges: cloudflareRanges() },
            client_ip_headers: ['CF-Connecting-IP'],
            routes,
          },
        },
      },
    },
  };
}

function maintPage(body) {
  const esc = String(body).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>维护中</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;color:#e2e8f0;
font:16px/1.7 system-ui,-apple-system,"PingFang SC","Microsoft Yahei",sans-serif;padding:24px}
.box{max-width:560px;text-align:center}.ic{font-size:44px;margin-bottom:8px}
h1{font-size:20px;margin:0 0 10px}p{color:#94a3b8;white-space:pre-wrap;margin:0}</style>
<div class="box"><div class="ic">🛠️</div><h1>站点维护中</h1><p>${esc}</p></div>`;
}

/** 是否落在静默时段（支持跨零点，如 23:00-07:00；可逗号分隔多段）。 */
const caddy = { ok: false, error: null, lastPush: 0, routeCount: 0 };

function cloudflareRanges() {
  const custom = String(process.env.CLOUDFLARE_IPS || '').trim();
  const base = custom ? custom.split(',').map((x) => x.trim()).filter(Boolean) : CLOUDFLARE_DEFAULT_RANGES.slice();
  // v0.29.163：cloudflared 就在本机，Caddy 看到的 TCP 对端是 127.0.0.1 —— 不把它算进
  // trusted_proxies，client_ip_headers 不生效，client_ip / 黑白名单就配了也白配。
  for (const lo of ['127.0.0.1/32', '::1/128']) if (!base.includes(lo)) base.push(lo);
  return base;
}

const { CADDY_ADMIN, accessLogPathForCaddy, otherLogPathForCaddy } = require('./paths');

module.exports = { buildCaddyConfig, buildMatch, buildRouteHandlers, caddy, cloudflareRanges, lastSkipped, maintPage, tunnelHostOf, PANEL_SLOT_RE, panelSlots, startPeerWatch, peerLive };
