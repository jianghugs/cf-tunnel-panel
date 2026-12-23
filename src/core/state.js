'use strict';
/**
 * 状态存储：默认结构、迁移、校验、落盘与备份
 * 从 src/server.js 按职责拆出（v0.9.0），仅做搬运，行为不变。
 */

const http=require('http');
  const fs=require('fs');
const path=require('path');
 const bcrypt=require('bcryptjs');

const { BACKUP_DIR, DATA_DIR, LOGLEVELS, PROTOCOLS, STATE_FILE } = require('./paths');
const { log, parseCidrs, parseHeaderLines, parseUpstream, rid } = require('./util');
let state = defaultState();
let lastMtime = 0;        // 上次读到的 state.json mtime
let lastWriteAt = 0;      // 本实例上次写盘的时刻
let lastCheckAt = 0;
let lastRecovery = null;  // 上次启动时从备份救回配置的记录（没发生就一直是 null）

function defaultState() {
  return {
    version: 2,
    // API 令牌（脚本/CI 用）：只存 sha256，明文只在创建那一刻返回一次
    tokens: [],
    settings: {
      caddyListen: process.env.CADDY_LISTEN || ':8080',
      notFoundBody:
        'cf-tunnel-panel：这条路径没有匹配的代理规则。\n请打开面板，添加一条匹配这条路径的规则。',
      panelTitle: 'Cloudflare 隧道面板',
      // 维护模式：整站（Caddy 那层）直接 503，出口/隧道不用动
      maintenance: { on: false, body: '站点正在维护，请稍后再来。', retryAfter: 300 },
      // 安全：全局 IP 黑名单（最先匹配）+ 可选限流（需自定义 Caddy 镜像）
      security: {
        ipDeny: '', rateLimit: { enabled: false, rps: 20, burst: 40 },
        // 登录口限速（v0.29.167）：撞库/爆破 /panel/login、/api/login 时按 IP 每分钟限次
        loginLimit: { enabled: true, paths: '/panel/login,/api/login', perMin: 10 },
        // 登录口 IP 白名单（v0.29.167）：不在名单里的 client_ip 访问这些 path 直接 403（默认关）
        loginAllow: { enabled: false, paths: '/panel/login', ips: '' },
        // 自动封禁（v0.29.162）：窗口内同一 IP 的 401/403 超阈值 → 写进 ipDeny，到期自动解
        autoBan: { enabled: true, threshold: 20, windowMin: 10, banHours: 24, excludePaths: '/v1' },
        autoBans: {},
      },
      // 通知：出口掉线 / 换域名 / Caddy 下发失败时推一条
      notify: {
        url: '', format: 'generic',
        // 多通道：每条 {id,name,format,url,secret,enabled}；为空时回落到下面的 url/format（老配置）
        channels: [],
        secret: '',       // 钉钉/飞书「加签」密钥（可选），只在 URL 里有 sign 校验时才需要
        events: { tunnelDown: true, tunnelUp: true, urlChange: true, caddyFail: true, sessionIp: true, loginNewIp: true, errorSpike: true, loginFail: true, authScan: true, selfcheck: true, promAlert: true, stateRecover: true },
        cooldownSec: 300,  // 同一事件多少秒内不重复提醒（0 = 不冷却）
        quietHours: '',    // 静默时段，如 "23:00-07:00"，可逗号分隔多段
        // 自定义文案模板（留空 = 用默认）：可用占位符 {event} {title} {text} {host} {time} {running}/{total}
        template: { title: '', text: '' },
      },
      // Cloudflare API（可选）：在面板里建隧道、建 CNAME、删隧道
      cf: { token: '', accountId: '', zoneId: '' },
      // Grafana 嵌入（可选）：把 Grafana 的单个 panel 直接嵌进首页
      // 需要 Grafana 侧 conf/grafana.ini 里 allow_embedding = true，并开启匿名只读（或允许第三方 cookie）
      // 外部监控：面板帮你查 Prometheus，不用再开一个标签页
      monitoring: { promUrl: 'http://127.0.0.1:9090' },
      alerts: { mutes: [], hookToken: '' },   // mutes: [{name,until,note}] 面板侧静默；hookToken: Alertmanager 回调令牌
      grafana: {
        enabled: false,
        url: '',                 // 例如 http://192.168.1.55:3000
        dashboard: '',           // <uid>/<slug>，例如 cfp-main/cf-tunnel-panel
        theme: '',               // '' 跟随面板 / dark / light
        panels: [],              // [{panelId, title, h}]，最多 3 个
      },
      // 其他节点（多机器 federation）：把别的机器上的面板 /healthz 收进来做只读观测。
      // 只读（版本/角色/隧道/漂移），不共享 session/state，不做跨机控制。
      peers: [],                 // [{id, name, url, enabled}]
      // 异地备份（SSH）：把 state.json / backups / config 打包推到另一台机器。
      // 私钥只存 data/remote-backup/id_ed25519（0600），这里只留指纹。
      remoteBackup: {
        enabled: false, host: '', port: 22, user: 'root', dir: '/root/cfp-backup',
        keep: 30, hours: 24, lastRunAt: 0, lastOk: null, lastMsg: '', lastSize: 0, keyHint: '',
        // lastOkAt = 最后一次**成功**的时间戳。lastRunAt 只说明「跑过」：备份每天跑、
        // 每天失败时它照样刷新，所以「多久没成功」必须单独记一个字段。
        lastOkAt: 0,
      },
    },
    // 多个隧道出口：每个 = 一条独立的 cloudflared 进程
    // 可以同时跑「快速隧道 + 命名隧道」或「多个命名隧道（不同账号/域名）」
    tunnels: [
      {
        id: 'main',
        name: '主隧道出口',
        enabled: true,
        mode: 'quick', // quick | named
        token: '',
        origin: `http://127.0.0.1:${(process.env.CADDY_LISTEN || ':8080').split(':').pop()}`,
        publicHostname: '',
        protocol: 'auto',
        loglevel: 'info',
        metricsPort: '',
        extraArgs: '',
      },
    ],
    routes: [
      {
        id: rid(),
        name: '演示服务（whoami）',
        enabled: true,
        host: '',
        path: '/demo',
        matchMethod: '',
        ipAllow: '',
        strip: true,
        upstream: 'http://127.0.0.1:8091',
        backupUpstream: '',
        lbTryDuration: 0,
        lbPolicy: 'round_robin',
        headersReq: '',
        headersRes: '',
        timeoutSec: 0,
        insecureSkipVerify: false,
        basicAuth: { user: '', hash: '' },
        note: '这是自带的演示上游，返回你的请求头信息。用来确认整条链路是通的。',
      },
    ],
    // 一次性分享链接：/s/<token>/ → 上游，到期自动失效
    shares: [],
    panel: { user: '', pass: '' },
    // 多用户：每项 { id, user, pass(bcrypt), role, perms, enabled, note, createdAt, lastLoginAt }
    // 内置管理员仍在 panel 里，不在这张表上（不可删、不可降权）。
    users: [],
    // 下面两个是 v0.29.73 之前的单槽位账号，启动时迁移进 users 后清空（保留字段只为兼容旧备份导入）。
    viewer: { user: '', pass: '' },
    operator: { user: '', pass: '' },
    totp: { enabled: false, secret: '', pending: '', recovery: [] },
  };
}

function deepDefault(target, def) {
  if (Array.isArray(def)) return Array.isArray(target) ? target : def;
  if (def && typeof def === 'object') {
    const out = Object.assign({}, def);
    for (const k of Object.keys(def)) out[k] = deepDefault(target ? target[k] : undefined, def[k]);
    if (target && typeof target === 'object') for (const k of Object.keys(target)) if (!(k in out)) out[k] = target[k];
    return out;
  }
  return target === undefined ? def : target;
}

function defaultOrigin() {
  return `http://127.0.0.1:${(process.env.CADDY_LISTEN || ':8080').split(':').pop()}`;
}

function newTunnel(patch = {}) {
  return Object.assign(
    {
      id: rid(),
      name: '新隧道出口',
      enabled: true,
      mode: 'quick',
      token: '',
      origin: defaultOrigin(),
      publicHostname: '',
      protocol: 'auto',
      loglevel: 'info',
      metricsPort: '',
      extraArgs: '',
    },
    patch
  );
}

// v2（单隧道 state.tunnel）→ v3（state.tunnels 数组）
function migrateState(obj) {
  // 老的「只读账号 / 运维账号」单槽位 → 用户表里的两条记录（同名同哈希），迁完把旧字段清空。
  // 幂等：清空后再进来什么都不做；账号名已被 users 占用时跳过，避免覆盖用户后来改的东西。
  if (!Array.isArray(obj.users)) obj.users = [];
  for (const slot of ['viewer', 'operator']) {
    const old = obj[slot] && typeof obj[slot] === 'object' ? obj[slot] : null;
    if (!old) continue;
    const name = String(old.user || '').trim();
    const hash = String(old.pass || '');
    if (name && hash && !obj.users.some((u) => u && u.user === name)) {
      obj.users.push({
        id: 'u' + rid().replace(/[^0-9a-z]/gi, '').slice(0, 12),
        user: name,
        pass: hash,
        role: slot === 'operator' ? 'operator' : 'viewer',
        perms: [],
        slot,
        enabled: true,
        note: slot === 'operator' ? '从旧运维账号迁移' : '从旧只读账号迁移',
        createdAt: Date.now(),
        lastLoginAt: 0,
      });
      log(`已把旧的${slot === 'operator' ? '运维' : '只读'}账号 ${name} 迁移进用户表`, 'panel');
    }
    old.user = '';
    old.pass = '';
  }
  // 老的单通道配置升成数组（保留原字段，读不到 channels 时仍能回落）
  const nt = obj.settings && obj.settings.notify;
  if (nt && !Array.isArray(nt.channels)) {
    nt.channels = [];
    if (String(nt.url || '').trim()) {
      nt.channels.push({
        id: 'c1', name: '默认通道', format: nt.format || 'generic',
        url: String(nt.url).trim(), secret: nt.secret || '', enabled: true,
      });
    }
  }
  if (Array.isArray(obj.tunnels) && obj.tunnels.length) return obj;
  const old = obj.tunnel && typeof obj.tunnel === 'object' ? obj.tunnel : null;
  obj.tunnels = [
    newTunnel({
      id: 'main',
      name: '主隧道出口',
      enabled: old ? old.autoStart !== false : true,
      mode: old && old.mode === 'named' ? 'named' : 'quick',
      token: (old && old.token) || '',
      origin: (old && old.origin) || defaultOrigin(),
      publicHostname: (old && old.publicHostname) || '',
      protocol: (old && old.protocol) || 'auto',
      loglevel: (old && old.loglevel) || 'info',
      metricsPort: (old && old.metricsPort) || '',
      extraArgs: (old && old.extraArgs) || '',
    }),
  ];
  delete obj.tunnel;
  return obj;
}

function normalizeTunnels() {
  const seen = new Set();
  state.tunnels = (Array.isArray(state.tunnels) ? state.tunnels : []).map((t) => {
    const merged = Object.assign(newTunnel(), t || {});
    if (!merged.id || seen.has(merged.id)) merged.id = rid();
    seen.add(merged.id);
    if (!['quick', 'named'].includes(merged.mode)) merged.mode = 'quick';
    if (!PROTOCOLS.includes(merged.protocol)) merged.protocol = 'auto';
    if (!LOGLEVELS.includes(merged.loglevel)) merged.loglevel = 'info';
    return merged;
  });
  if (!state.tunnels.length) state.tunnels = [newTunnel({ id: 'main', name: '主隧道出口' })];
}

// 标记：state.json 不存在、用默认配置起的状态。用来防止「空白实例把线上 Caddy 冲掉」——
// 真实事故两次：CI 的 e2e（2026-11-15）和本地起的第二个实例（2026-11-16），
// 都是拿一份空 state 直接 pushCaddy，把线上 6 条规则冲成 1 条。
let freshState = false;

// 把一段 state.json 文本解析并装进模块变量（首次加载与「从备份恢复」共用同一条路径）
function applyRaw(raw) {
  const parsed = JSON.parse(raw);
  migrateState(parsed);
  state = deepDefault(parsed, defaultState());
  state.version = 3;
  normalizeTunnels();
  freshState = false;
}

// state.json 读不出来 / 解析不了时，从 data/backups 里捞一份能用的救回来。
// 注意：备份是直接 JSON.stringify(state) 落盘的 —— 如果内存里已经坏了，备份也会是坏的，
// 所以必须逐份 JSON.parse 校验，并优先挑 routes/tunnels 非空的那份。
function recoverFromBackup(err) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const corrupt = `${STATE_FILE}.corrupt-${stamp}`;
  try {
    fs.renameSync(STATE_FILE, corrupt);
  } catch (e) {
    log(`[state] 坏文件改名失败：${e.message}`);
  }

  let files = [];
  try {
    files = fs.readdirSync(BACKUP_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const p = path.join(BACKUP_DIR, f);
        let m = 0;
        try { m = fs.statSync(p).mtimeMs || 0; } catch { /* 读不到时间就排在最老 */ }
        return { f, p, m };
      })
      .sort((a, b) => b.m - a.m);
  } catch { /* 没有备份目录 */ }

  let pickMe = null;
  for (const it of files) {
    let obj = null;
    try { obj = JSON.parse(fs.readFileSync(it.p, 'utf8')); } catch { continue; }  // 这份也坏，跳过
    const nR = Array.isArray(obj.routes) ? obj.routes.length : 0;
    const nT = Array.isArray(obj.tunnels) ? obj.tunnels.length : 0;
    const cand = { f: it.f, m: it.m, raw: JSON.stringify(obj, null, 2), nR, nT };
    if (nR > 0 || nT > 0) { pickMe = cand; break; }   // 优先「有内容」的那份
    if (!pickMe) pickMe = cand;                       // 兜底：空配置也比默认配置强
  }
  if (!pickMe) return null;

  try {
    // 临时文件名带 pid：两个进程（比如手滑起了第二个实例共用 data）同时 saveState 时
    // 各写各的 tmp，最后一次 rename 生效，不会出现「交错的半份 JSON」被 rename 成正式文件。
    const tmp = `${STATE_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, pickMe.raw, { mode: 0o600 });
    fs.renameSync(tmp, STATE_FILE);
  } catch (e) {
    log(`[state] 把备份写回失败：${e.message}`);
    return null;
  }
  try {
    applyRaw(pickMe.raw);
  } catch (e) {
    log(`[state] 备份内容也无法应用：${e.message}`);
    return null;
  }
  lastMtime = Date.now();
  lastWriteAt = Date.now();
  log(`[state] 已从备份恢复配置：${pickMe.f}（规则 ${pickMe.nR} 条 / 出口 ${pickMe.nT} 条），坏文件另存为 ${path.basename(corrupt)}`);
  return {
    at: Date.now(),
    from: pickMe.f,
    backupAt: pickMe.m || 0,
    routes: pickMe.nR,
    tunnels: pickMe.nT,
    corrupt: path.basename(corrupt),
    reason: String((err && err.message) || '未知错误'),
  };
}

function loadState() {
  try {
    const st = fs.statSync(STATE_FILE);
    lastMtime = st.mtimeMs || 0;
  } catch { /* 文件不存在：下面 readFileSync 会抛 ENOENT */ }

  let raw = null;
  try {
    raw = fs.readFileSync(STATE_FILE, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') {   // 真·首次启动：用默认配置，别去动备份
      normalizeTunnels();
      freshState = true;
      return;
    }
    log(`[state] 读取失败（${e.message}），尝试从备份恢复`);
    lastRecovery = recoverFromBackup(e);
    if (!lastRecovery) { normalizeTunnels(); freshState = false; }
    return;
  }

  try {
    applyRaw(raw);
  } catch (e) {
    log(`[state] 解析失败（${e.message}），尝试从备份恢复`);
    lastRecovery = recoverFromBackup(e);
    if (!lastRecovery) { normalizeTunnels(); freshState = false; }
  }
}

function isFreshState() {
  return freshState;
}


/**
 * 另一实例改了配置 → 本实例的 state 也要跟着刷新（横向扩展）。
 *
 * 为什么必须有：Caddy 会把页面请求轮流发给两个实例，如果备份实例一直用
 * 启动时那份 state，用户改完规则切到另一个实例的页面就会看到旧配置，
 * 甚至会以为自己没保存成功。
 *
 * 只在磁盘比我们「新」时才重新加载，并且不会覆盖本实例刚写下去的内容。
 */
function maybeReloadState(maxAgeMs = 2000) {
  const now = Date.now();
  if (now - lastCheckAt < maxAgeMs) return false;
  lastCheckAt = now;
  let mtime = 0;
  try { mtime = fs.statSync(STATE_FILE).mtimeMs || 0; } catch { return false; }
  if (!mtime || mtime <= lastMtime || mtime <= lastWriteAt) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    migrateState(parsed);
    const next = deepDefault(parsed, defaultState());
    next.version = 3;
    state = next;
    normalizeTunnels();
    lastMtime = mtime;
    log('检测到另一个实例改了配置，已重新加载 state.json', 'panel');
    return true;
  } catch { return false; }
}

// ---------------------------------------------------------------- 滚动备份
// 老策略是「每存一次写一份，只按文件名裁到 20 份」。实测会被一次全量 API 回归打穿：
// 一秒内连存 19 次，20 个名额当场占满，备份跨度只剩 15 分钟，昨天和今早的正常配置
// 全被挤掉 —— 改坏配置时能回滚的点全是测试中间态（2026-12-03 演练发现）。
// 现策略：内容没变就不写 → 同一分钟同一原因只留最后一份 → 分层保留
// （最近 20 份 + 24 小时内每小时首份 + 30 天内每天首份 + 硬上限 200 份）。
const BK_RECENT = 20;
const BK_HOUR_MS = 3600e3;
const BK_DAY_MS = 24 * BK_HOUR_MS;
const BK_HOUR_KEEP_MS = 24 * BK_HOUR_MS;
const BK_DAY_KEEP_MS = 30 * BK_DAY_MS;
const BK_HARD_MAX = 200;

// 噪音类备份（槽位切换、缓存预热…）一天能写几十次，只占名额不提供信息：
// 单独限额，不挤占上面那 20 个"真快照"的名额。
// 实测只有这两类在刷屏：panel-slot（槽位切换）与 cache-warm（缓存预热）。
// 'save' 是默认原因、含义不明确，不当噪音处理——宁可多留真快照。
const BK_NOISE = new Set(['cache-warm', 'panel-slot']);
const BK_NOISE_KEEP = 2;        // 每种噪音原因最多留 2 份
const BK_NOISE_GAP_MS = 600e3;  // 同一噪音原因 10 分钟内只写一次
const BK_DEDUP_SCAN = 10;       // 内容去重比对最近 10 份（原来只比最后一份，交替写就漏了）

/** 从备份文件名取 reason：`2026-11-05T03-00-00-000Z-cache-warm.json` → `cache-warm`。
 *  别用 /-([a-z0-9-]+)\.json$/i 抓：reason 自身带连字符、又有 /i，
 *  最左匹配会把时间戳尾巴一起吞掉（实测抓到 `11-05T03-00-00-000Z-cache-warm`）。*/
function backupReasonOf(f) {
  const m = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-(.+)\.json$/.exec(String(f || ''));
  return m ? m[1] : '';
}

function listBackupFiles() {
  // 只数 .json：backups/ 下还可能有别的目录（如 audit-cleanup/），
  // 不过滤会把它当"最老的备份"去 unlink，抛错又被外层 catch 吞掉，备份就永远不清理了
  try { return fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.json')).sort(); } catch { return []; }
}

function backupTimeMs(name) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(String(name || ''));
  if (!m) return 0;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]);
}

function pruneBackups(all) {
  // 先把噪音类备份裁到每种原因最近 BK_NOISE_KEEP 份，别让它们挤占真快照的名额
  const byReason = new Map();
  for (const f of all) {
    const r = backupReasonOf(f);
    if (!r || !BK_NOISE.has(r)) continue;
    if (!byReason.has(r)) byReason.set(r, []);
    byReason.get(r).push(f);
  }
  const dropNoise = new Set();
  for (const list of byReason.values()) {
    for (const f of list.slice(0, Math.max(0, list.length - BK_NOISE_KEEP))) dropNoise.add(f);
  }
  const files = all.filter((f) => !dropNoise.has(f));
  const keep = new Set(files.slice(-BK_RECENT));
  const now = Date.now();
  const seenHour = new Set();
  const seenDay = new Set();
  const older = files.slice(0, Math.max(0, files.length - BK_RECENT));
  for (const f of older) {
    const t = backupTimeMs(f);
    if (!t) continue;
    if (now - t <= BK_HOUR_KEEP_MS) {
      const h = Math.floor(t / BK_HOUR_MS);
      if (!seenHour.has(h)) { seenHour.add(h); keep.add(f); }
      continue;
    }
    if (now - t <= BK_DAY_KEEP_MS) {
      const d = Math.floor(t / BK_DAY_MS);
      if (!seenDay.has(d)) { seenDay.add(d); keep.add(f); }
    }
  }
  const kept = files.filter((f) => keep.has(f));
  while (kept.length > BK_HARD_MAX) keep.delete(kept.shift());
  let removed = 0;
  const drop = new Set(dropNoise);
  for (const f of files) if (!keep.has(f)) drop.add(f);
  for (const f of drop) {
    try { fs.unlinkSync(path.join(BACKUP_DIR, f)); removed++; } catch {}
  }
  return removed;
}

function writeBackup(reason) {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const json = JSON.stringify(state, null, 2);
    const files = listBackupFiles();
    const noise = BK_NOISE.has(reason);
    // ① 内容没变就别存：回归测试、重复点保存都会触发，纯噪音。
    //    只跟"最后一份"比不够——panel-slot 与 cache-warm 交替写时内容互不相同，
    //    每份都被算成"变了"，同一份状态被反复落盘，最后把真快照挤没了。改成扫最近若干份。
    for (const f of files.slice(-BK_DEDUP_SCAN)) {
      try { if (fs.readFileSync(path.join(BACKUP_DIR, f), 'utf8') === json) return; } catch {}
    }
    // ② 噪音原因限频：一次发布能触发十几回槽位切换/预热
    if (noise) {
      const same = files.filter((f) => backupReasonOf(f) === reason);
      const lastT = same.length ? backupTimeMs(same[same.length - 1]) : 0;
      if (lastT && Date.now() - lastT < BK_NOISE_GAP_MS) return;
    }
    // ② 同一分钟内同一原因只留最后一份：批量操作会连存十几次
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const minute = stamp.slice(0, 16);   // 如 2026-12-03T02-51
    const suffix = '-' + reason + '.json';
    for (const f of files) {
      if (f.startsWith(minute) && f.endsWith(suffix)) {
        try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch {}
      }
    }
    fs.writeFileSync(path.join(BACKUP_DIR, `${stamp}-${reason}.json`), json, { mode: 0o600 });
    pruneBackups(listBackupFiles());
  } catch {}
}

function saveState(reason = 'save') {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // 临时文件名带 pid：两个进程（比如手滑起了第二个实例共用 data）同时 saveState 时
    // 各写各的 tmp，最后一次 rename 生效，不会出现「交错的半份 JSON」被 rename 成正式文件。
    const tmp = STATE_FILE + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, STATE_FILE);
  lastWriteAt = Date.now();
  try { lastMtime = fs.statSync(STATE_FILE).mtimeMs || lastMtime; } catch {}
  writeBackup(reason);
}


// ---------------------------------------------------------------- 单实例锁
// 两个面板同时跑会互相覆盖 state.json，更糟的是其中一方可能把 Caddy 配置推成别人的版本
// （CI 起第二个实例时就真发生过：线上路由被冲成 bootstrap 的 2 条）。
// 锁文件里记 pid + 启动时间；判断"进程还活着"时同时核对 /proc/<pid>/cmdline，
// 避免容器重启后 pid 被复用导致误判（容器里 PID 1 永远是 node，最容易踩）。
let lockFile = '';

function pidLooksLikePanel(pid) {
  try {
    const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    return cmd.includes('server.js');
  } catch {
    return false;
  }
}

function acquireLock(file) {
  lockFile = file;
  try {
    const prev = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (prev && prev.pid && prev.pid !== process.pid && pidLooksLikePanel(prev.pid)) {
      return { ok: false, holder: prev };
    }
  } catch {}
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: Date.now(), host: require('os').hostname() }), { mode: 0o600 });
  } catch (e) {
    return { ok: false, holder: { error: e.message } };
  }
  const release = () => { try { fs.unlinkSync(lockFile); } catch {} };
  process.on('exit', release);
  return { ok: true };
}

// ---------------------------------------------------------------- 日志
function validateRoutes(list, prevRoutes = []) {
  if (!Array.isArray(list)) throw new Error('routes 必须是数组');
  const out = [];
  for (const [idx, r] of list.entries()) {
    // 元素不是对象时（前端传了 [null]），原来会在下一行读 r.upstream 抛 TypeError，
    // 报错原文「Cannot read properties of null (reading 'upstream')」直接漏给客户端。
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      throw new Error(`第 ${idx + 1} 条规则格式不对（应该是一个对象）`);
    }
    const up = String(r.upstream || '').trim();
    if (!up) throw new Error(`第 ${idx + 1} 条规则缺少上游地址`);
    // 上游必须是「host:port」或「带协议的完整地址」；只写个名字（如 not-a-url）Caddy 也连不上
    if (!/^https?:\/\/[^\s/]+/i.test(up) && !/^[\w.\-\[\]:]+:\d+$/.test(up)) {
      throw new Error(`第 ${idx + 1} 条：上游要写成 host:port 或 http://host:port，收到「${up.slice(0, 40)}」`);
    }
    parseUpstream(up);
    if (r.backupUpstream) parseUpstream(r.backupUpstream);
    parseHeaderLines(r.headersReq);
    parseHeaderLines(r.headersRes);
    parseCidrs(r.ipAllow);
    let p = String(r.path || '').trim();
    if (p && !p.startsWith('/')) p = '/' + p;
    if (p.includes('*') && !p.endsWith('*')) throw new Error(`第 ${idx + 1} 条：路径通配符只支持结尾，如 /files/*`);
    const rwFrom = String((r.rewrite && r.rewrite.from) || '').trim();
    const rwTo = String((r.rewrite && r.rewrite.to) || '').trim();
    if (rwFrom && !rwFrom.startsWith('/')) throw new Error(`第 ${idx + 1} 条：重写 from 要以 / 开头，收到「${rwFrom}」`);
    if ((rwFrom && !rwTo) || (!rwFrom && rwTo)) throw new Error(`第 ${idx + 1} 条：重写 from / to 要成对填写`);

    const method = String(r.matchMethod || '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    for (const m of method) if (!METHODS.includes(m)) throw new Error(`不支持的方法: ${m}`);

    const prev = prevRoutes.find((x) => x.id === r.id) || {};
    const prevAuth = prev.basicAuth || { user: '', hash: '' };
    // 允许调用方直接给 bcrypt 哈希（声明式配置还原 / 备份导入都是这样回来的：
    // 导出时刻意不带哈希，回来时若同一 id 还在就沿用旧哈希，不在就要求显式提供哈希）
    const incHash = r.basicAuth && typeof r.basicAuth.hash === 'string' ? r.basicAuth.hash : '';
    const keepHash = /^\$2[aby]\$/.test(incHash) ? incHash : prevAuth.hash || '';
    let auth = { user: String((r.basicAuth && r.basicAuth.user) || '').trim(), hash: keepHash };
    const newPass = r.basicAuth && typeof r.basicAuth.password === 'string' ? r.basicAuth.password : '';
    if (auth.user && newPass) auth.hash = bcrypt.hashSync(newPass, 10);
    if (auth.user && !auth.hash) throw new Error(`第 ${idx + 1} 条：开启了基础认证但没有设置密码`);
    if (!auth.user) auth = { user: '', hash: '' };

    out.push({
      id: r.id || rid(),
      name: String(r.name || '').slice(0, 80),
      enabled: r.enabled !== false,
      tunnelId: String(r.tunnelId || '').slice(0, 40),
      host: String(r.host || '').slice(0, 300),
      path: p.slice(0, 200),
      matchMethod: method.join(','),
      ipAllow: String(r.ipAllow || '').slice(0, 300),
      strip: !!r.strip,
      upstream: up.slice(0, 300),
      backupUpstream: String(r.backupUpstream || '').slice(0, 300),
      lbTryDuration: Math.max(0, Math.min(120, Number(r.lbTryDuration) || 0)),
      lbPolicy: LB_POLICIES.includes(r.lbPolicy) ? r.lbPolicy : 'round_robin',
      headersReq: String(r.headersReq || '').slice(0, 2000),
      headersRes: String(r.headersRes || '').slice(0, 2000),
      timeoutSec: Math.max(0, Math.min(3600, Number(r.timeoutSec) || 0)),
      insecureSkipVerify: !!r.insecureSkipVerify,
      basicAuth: auth,
      rateLimit: {
        enabled: !!(r.rateLimit && r.rateLimit.enabled),
        rps: Math.max(0, Math.min(100000, Number(r.rateLimit && r.rateLimit.rps) || 0)),
        burst: Math.max(0, Math.min(1000000, Number(r.rateLimit && r.rateLimit.burst) || 0)),
      },
      rewrite: {
        from: String((r.rewrite && r.rewrite.from) || '').trim().slice(0, 200),
        to: String((r.rewrite && r.rewrite.to) || '').trim().slice(0, 200),
      },
      note: String(r.note || '').slice(0, 300),
    });
  }
  return out;
}

function publicRoute(r) {
  return Object.assign({}, r, { basicAuth: { user: (r.basicAuth && r.basicAuth.user) || '', hasPassword: !!((r.basicAuth && r.basicAuth.hash)) } });
}

// ---------------------------------------------------------------- 上游自检
/** TCP 探一次上游端口，再按需发一个 HTTP 请求看状态码。给面板「测一下」用。 */
function publicSettings() {
  const s = JSON.parse(JSON.stringify(state.settings));
  s.cf = { accountId: s.cf.accountId, zoneId: s.cf.zoneId, hasToken: !!s.cf.token };
  s.monitoring = { promUrl: String((s.monitoring && s.monitoring.promUrl) || '') };
  s.grafana = {
    enabled: !!(s.grafana && s.grafana.enabled),
    url: (s.grafana && s.grafana.url) || '',
    lanUrl: (s.grafana && s.grafana.lanUrl) || '',
    dashboard: (s.grafana && s.grafana.dashboard) || '',
    theme: (s.grafana && s.grafana.theme) || '',
    panels: ((s.grafana && s.grafana.panels) || []).slice(0, 3),
  };
  // v0.29.73 起这两个槽位落在用户表里（用 slot 字段认），旧前端与旧备份仍按同样 schema 读
  const slotOne = (slot) => (state.users || []).find((u) => u && u.slot === slot) || null;
  const _v = slotOne('viewer');
  const _o = slotOne('operator');
  s.viewer = { user: (_v && _v.user) || '', hasPass: !!(_v && _v.pass) };
  s.operator = { user: (_o && _o.user) || '', hasPass: !!(_o && _o.pass) };
  s.totp = { enabled: !!(state.totp && state.totp.enabled), recoveryLeft: ((state.totp && state.totp.recovery) || []).length };
  delete s.totp.secret;
  s.notify = {
    channels: (Array.isArray(s.notify.channels) ? s.notify.channels : []).map((c, i) => ({
      id: String(c.id || `c${i + 1}`),
      name: String(c.name || `通道 ${i + 1}`),
      format: String(c.format || 'generic'),
      hasUrl: !!String(c.url || '').trim(),
      hasSecret: !!String(c.secret || '').trim(),
      chatId: String(c.chatId || ''),
      enabled: c.enabled !== false,
    })),
    format: s.notify.format,
    events: s.notify.events,
    hasUrl: !!s.notify.url,
    hasSecret: !!s.notify.secret,
    cooldownSec: s.notify.cooldownSec || 0,
    quietHours: s.notify.quietHours || '',
    template: { title: (s.notify.template && s.notify.template.title) || '', text: (s.notify.template && s.notify.template.text) || '' },
  };
  return s;
}

/**
 * 跨模块只读/可写代理：其他模块 require 后当作 `state` 直接用，
 * 读写都落到本模块内部的同一个对象上（避免把 state 复制成多份）。
 */
const stateProxy = new Proxy({}, {
  get: (_, k) => state[k],
  set: (_, k, v) => { state[k] = v; return true; },
  has: (_, k) => k in state,
  ownKeys: () => Reflect.ownKeys(state),
  getOwnPropertyDescriptor: (_, k) => {
    const d = Reflect.getOwnPropertyDescriptor(state, k);
    return d ? { ...d, configurable: true } : undefined;
  },
  deleteProperty: (_, k) => { delete state[k]; return true; },
});

const { LB_POLICIES, METHODS } = require('./paths');

/**
 * 整体替换状态（导入/回滚用）。必须走这个函数，否则别的模块的 stateProxy 会看到旧对象。
 */
function setState(next) { state = next; }

module.exports = { isFreshState, maybeReloadState, acquireLock, stateProxy, setState, deepDefault, defaultOrigin, defaultState, loadState, migrateState, newTunnel, normalizeTunnels, publicRoute, publicSettings, saveState, state, validateRoutes, lastRecovery: () => lastRecovery };