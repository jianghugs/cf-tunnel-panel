'use strict';
/**
 * 一键体检：把「面板到底哪里不对」一次性查出来。
 *
 * 为什么要有：出问题时，线索分散在四个地方 —— 面板自己的 /healthz、Caddy 的 admin
 * 接口、每个出口的 cloudflared 进程、以及外部依赖（Prometheus / Grafana）。
 * 以前要靠人一个个 curl；现在一个按钮，每条都给「结论 + 证据 + 怎么办」。
 *
 * 设计取舍：
 * - 全部并行、单个超时 3 秒，最慢一次体检 ≈ 3 秒（有一个卡住也不会拖死整页）
 * - 任何一条抛错都只影响它自己，不吞掉其它结论
 * - 状态只有三档：ok / warn / fail（warn = 能用但有隐患，fail = 这条链路断了）
 */

const fs = require('fs');
const path = require('path');
const { ACCESS_LOG_FILE, BACKUP_DIR, CADDY_ADMIN, DATA_DIR, STATE_FILE, pkgVersion } = require('./paths');

const TIMEOUT = 3000;

const http = require('http');
const https = require('https');
const dns = require('dns');

/**
 * 强制走 IPv4 的一次 GET，用来兜住「本机没有 IPv6 出口」的假失败。
 *
 * 为什么需要：这台机器（和容器）的 DNS 同时返回 A 与 AAAA，但没有 v6 出口。
 * Node 的 fetch 底下是 undici，遇到「AAAA 先回来、v6 又不通」会一路等到超时
 * （实测稳定 ~520ms 后 ETIMEDOUT，而同一容器里 curl 是 200）——出口自检于是
 * 每次都报 warn，久了就没人再看这条警告。所以第一次失败后再兜一次：
 * 自己解析 A 记录、按 IP 连、用 servername 带上 SNI，行为等同 curl -4。
 */
const { getV4 } = require('./httpv4');

async function fetchText(url, ms = TIMEOUT, headers = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers, signal: ctrl.signal, redirect: 'manual' });
    const text = await r.text().catch(() => '');
    return { status: r.status, text };
  } finally {
    clearTimeout(timer);
  }
}

const kb = (n) => {
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(1)} GB`;
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
};
const short = (x) => String(x || '').slice(0, 8);
const trimUrl = (u) => String(u || '').trim().replace(/\/+$/, '');

/** 单条检查的统一外壳：计时 + 兜住异常 */
async function step(id, name, fn) {
  const t0 = Date.now();
  try {
    const out = (await fn()) || {};
    return { id, name, status: out.status || 'ok', detail: out.detail || '', hint: out.hint || '', ms: Date.now() - t0 };
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? `超时（${TIMEOUT}ms 没响应）` : (e && e.message) || String(e);
    return { id, name, status: 'fail', detail: msg, hint: '', ms: Date.now() - t0 };
  }
}

/**
 * @param {object} state   当前 state（含 settings / tunnels / routes）
 * @param {object} ctx     { runtime, version, code, imageCode, drift, role }
 */
/** 可以点名的检查项（出口那几项是动态的 exit-<id>，不在这里列） */
const CHECK_IDS = ['version', 'role', 'caddy', 'routes', 'shadow', 'flaps',
  'prometheus', 'scrape', 'grafana', 'disk', 'state', 'logs', 'cert', 'slots', 'hooktoken', 'drill'];

async function runChecks(state, ctx = {}, opts = {}) {
  const s = state || {};
  const settings = s.settings || {};
  const runtime = ctx.runtime || {};
  const tasks = [];                 // 先全部发出去，最后一起等：12 项并行最慢 ≈ 6 秒
  // 外面（cron / 监控）常只关心几项：?ids=caddy,disk 就真的不去探出口，省掉最慢的那几次 HTTP
  const want = Array.isArray(opts.ids) && opts.ids.length ? new Set(opts.ids) : null;
  const push = (id, name, fn) => { if (!want || want.has(id)) tasks.push(step(id, name, fn)); };

  // 1) 版本与代码指纹：docker cp 部署过的老坑
  push('version', '版本与代码一致', async () => {
    const drift = ctx.drift === true;
    return {
      status: drift ? 'warn' : 'ok',
      detail: `${ctx.version || pkgVersion()} · 代码 ${short(ctx.code)}${ctx.imageCode || ctx.build ? ` · 镜像 ${short(ctx.imageCode || ctx.build)}` : ''}`,
      hint: drift ? '运行中的代码和镜像里打包的不一样（很可能是 docker cp 临时改过）。重新构建镜像再滚动升级即可消除。' : '',
    };
  });

  // 2) 实例角色
  push('role', '实例角色', async () => {
    const role = ctx.role || 'leader';
    return {
      status: role === 'standby' ? 'warn' : 'ok',
      detail: role === 'standby' ? '只读备份实例（写操作会 409）' : '主实例（leader，负责下发配置）',
      hint: role === 'standby' ? '这是滚动升级期间的正常状态。如果一直停在 standby，说明主实例的租约没释放。' : '',
    };
  });

  // 3) Caddy 管理接口
  push('caddy', 'Caddy 管理接口', async () => {
    // Caddy 的 admin 接口会校验 Origin，必须带（和 pusher.js 下发时同一个值）
    const r = await fetchText(`${CADDY_ADMIN}/config/`, TIMEOUT, { Origin: CADDY_ADMIN });
    if (r.status >= 200 && r.status < 300) return { status: 'ok', detail: `${CADDY_ADMIN} 有响应（HTTP ${r.status}）` };
    return {
      status: 'fail',
      detail: `HTTP ${r.status}`,
      hint: 'Caddy 容器可能没起来，或 admin 端口不是 20190。看 `docker ps | grep caddy`。',
    };
  });

  // 4) 已载入的路由数
  push('routes', '规则数一致', async () => {
    const loaded = runtime.caddy ? runtime.caddy.routeCount : null;
    // 路由上的是 enabled（不是 disabled）；原写法 filter(x => !x.disabled) 永远是全量，
    // 停用一条规则之后就会一直误报。
    const local = (s.routes || []).filter((x) => x.enabled !== false).length;
    // routeCount = buildCaddyConfig() 的总路由数 - 1，里面含 ipDeny / 全局限流 / loginLimit /
    // loginAllow 这些全局防护路由。原以为「业务规则条数 === routeCount」，一有全局路由就永远差几
    // 条 → 自检从此天天 warn（长期 1 条 warn 就是这么来的）。期望值改成构建器实际产出的条数。
    let expect = local;
    try { expect = require('./caddy').buildCaddyConfig().apps.http.servers.main.routes.length - 1; } catch { /* 回退业务条数 */ }
    const caddyOk = !!(runtime.caddy && runtime.caddy.ok);
    // 备份实例从不推 Caddy 配置，lastPush 天然是空的 —— 拿它当「下发失败」会让人以为坏了
    if ((ctx.role || 'leader') === 'standby') {
      return { status: 'ok', detail: `备份实例不下发配置（本地 ${local} 条，Caddy 由主实例维护）` };
    }
    if (!caddyOk) return { status: 'fail', detail: '最后一次下发失败', hint: (runtime.caddy && runtime.caddy.error) || '看「规则」页顶部提示' };
    if (loaded === null || loaded === undefined) return { status: 'warn', detail: '拿不到 Caddy 的规则数' };
    return {
      status: loaded === expect ? 'ok' : 'warn',
      detail: `本地 ${local} 条规则 · 期望下发 ${expect} 条（含全局防护）· Caddy 里 ${loaded} 条`,
      hint: loaded === expect ? '' : '两边不一致说明最后一次下发没完全生效；点「规则」页的「下发到 Caddy」重试。',
    };
  });

  // 5) 遮蔽检测（path:/ 吃掉同域名其它路径那个坑）
  push('shadow', '规则遮蔽', async () => {
    const list = (runtime.caddy && runtime.caddy.shadowed) || [];
    if (!list.length) return { status: 'ok', detail: '没有规则被同域名的更宽规则吃掉' };
    return {
      status: 'warn',
      detail: `${list.length} 条被遮蔽`,
      hint: list.slice(0, 3).map((x) => `${x.path || x.host} 被 ${x.by || '?'} 覆盖`).join('；'),
    };
  });

  // 6) 出口：进程状态 + 公网可访问性（最多查 5 个，免得一次体检拖太久）
  const exits = (s.tunnels || []).filter((t) => t.mode === 'named');
  for (const t of exits.slice(0, 5)) {
    push(`exit-${t.id}`, `出口：${t.name || t.id}`, async () => {
      const rt = runtime.tunnels && runtime.tunnels[t.id];
      const st = rt ? rt.status : 'stopped';
      const url = (rt && (rt.publicUrl || rt.url)) || '';
      // 备份实例按设计不持 cloudflared 连接器（PANEL_HA_WARM=1 才热备）。
      // 这里要是报「进程没在跑」，用户会以为出口挂了 —— 跳过，既不算失败也不算通过。
      if ((ctx.role || 'leader') === 'standby' && st !== 'running') {
        return { status: 'skip', detail: '备份实例不持有连接器（出口由主实例承载）', hint: '滚动升级期间这是正常状态；看出口状态请到主实例。' };
      }
      if (st !== 'running') {
        return { status: 'fail', detail: `进程没在跑（${st}）`, hint: '在「隧道出口」页点「启动」；反复退出看日志里的 cloudflared 报错。' };
      }
      if (!url) return { status: 'warn', detail: '在跑，但没有公网地址' };
      // 走公网（过 Cloudflare 边缘）本来就慢：一个来回 1.5–2.5 秒很常见，
      // 给 6 秒，超时只算「注意」——超时常常只是慢，不代表坏了，误报比漏报更烦人
      let r = null;
      try {
        r = await fetchText(url, 6000);
      } catch (e) {
        // 先兜一次 IPv4：本机没有 v6 出口时 fetch 会假失败（见 getV4 注释）
        try {
          const v4 = await getV4(url, 6000);
          const ok4 = v4.status < 500;
          return {
            status: ok4 ? 'ok' : 'warn',
            detail: `${url} → HTTP ${v4.status}（IPv4 兜底成功，${v4.ip}）`,
            hint: ok4 ? '' : 'cloudflared 在跑但对端返回 5xx；多半是背后那个上游服务挂了，或 Cloudflare 侧的 ingress 没指到这里。',
          };
        } catch (e2) {
          // 兜底也没通，才按原来的判断报
        }
        const slow = e && e.name === 'AbortError';
        return {
          status: 'warn',
          detail: slow ? '6 秒没响应（可能只是慢）' : `请求失败：${(e && e.message) || e}`,
          hint: slow ? '经 Cloudflare 边缘访问本来就慢；连续几次都这样，再看 cloudflared 日志和上游服务。' : '检查 cloudflared 是否真的注册到了边缘（看面板日志）。',
        };
      }
      const healthy = r.status < 500;
      return {
        status: healthy ? 'ok' : 'warn',
        detail: `${url} → HTTP ${r.status}`,
        hint: healthy ? '' : 'cloudflared 在跑但对端返回 5xx；多半是背后那个上游服务挂了，或 Cloudflare 侧的 ingress 没指到这里。',
      };
    });
  }

  // 6b) 出口链路稳定性：cloudflared 与边缘之间的 QUIC 断线重连不会让进程退出，
  // 面板上原本完全看不见 —— 但访客那一刻就是「网站抽了一下」，所以单独查一次。
  push('flaps', '出口链路稳定性', async () => {
    const running = (s.tunnels || [])
      .filter((t) => t.mode === 'named')
      .map((t) => ({ name: t.name || t.id, rt: (runtime.tunnels || {})[t.id] }))
      .filter((x) => x.rt && x.rt.status === 'running');
    if (!running.length) return { status: 'ok', detail: '没有在运行的出口' };
    // 刚启动/刚重启的出口一定会重连一次，那是启动过程不是链路抖动
    const fresh = running.filter((x) => x.rt.startedAt && Date.now() - x.rt.startedAt < 60000);
    if (fresh.length === running.length) {
      return { status: 'ok', detail: `出口刚启动不到 1 分钟（${fresh.map((x) => x.name).join('、')}），先不判定链路稳定性` };
    }
    const steady = running.filter((x) => !fresh.includes(x));
    const total = steady.reduce((n, x) => n + (x.rt.flaps10m || 0), 0);
    const worst = steady.slice().sort((a2, b2) => (b2.rt.flaps10m || 0) - (a2.rt.flaps10m || 0))[0];
    if (total >= 3) {
      return {
        status: 'warn',
        detail: `最近 10 分钟共 ${total} 次网络重连（最多的是「${worst.name}」${worst.rt.flaps10m} 次）`,
        hint: 'cloudflared 到 Cloudflare 边缘的 QUIC 连接在抖，常见原因是家宽上行丢包或 NAT 会话超时。可在「出口设置」里把协议从 auto 改成 http2（走 TCP，穿 NAT 更稳），改完点保存并重启该出口。',
      };
    }
    return { status: 'ok', detail: total ? `最近 10 分钟 ${total} 次网络重连（偶发，属正常）` : '最近 10 分钟没有网络重连' };
  });

  // 7) Prometheus
  const prom = trimUrl((settings.monitoring || {}).promUrl);
  push('prometheus', 'Prometheus', async () => {
    if (!prom) return { status: 'warn', detail: '没配地址', hint: '设置 → 监控嵌入 → Prometheus 地址' };
    const r = await fetchText(`${prom}/-/ready`);
    return {
      status: r.status === 200 ? 'ok' : 'fail',
      detail: `${prom} → HTTP ${r.status}`,
      hint: r.status === 200 ? '' : 'Prometheus 容器没起来，或地址写错（端口默认 9090）。',
    };
  });

  // 7b) Prometheus 有没有真的抓到面板（ready 只是它自己活着）
  push('scrape', 'Prometheus 抓到面板', async () => {
    if (!prom) return { status: 'warn', detail: '没配 Prometheus 地址' };
    const r = await fetchText(`${prom}/api/v1/targets`);
    let list = [];
    try { list = (JSON.parse(r.text).data.activeTargets) || []; } catch { return { status: 'warn', detail: '拿不到 targets（接口格式变了？）' }; }
    const up = list.filter((t) => t.health === 'up').length;
    const down = list.filter((t) => t.health !== 'up');
    // 双槽位部署：滚动升级时总有一色停着，它的 target 必然 down，不算故障
    const SLOT = /:(8090|8095)\b/;
    const realDown = down.filter((t) => !SLOT.test(t.scrapeUrl || t.labels.instance || ''));
    return {
      status: realDown.length ? 'fail' : up ? 'ok' : 'warn',
      detail: `${up}/${list.length} 在抓${down.length && !realDown.length ? `（另 ${down.length} 个是停着的备份槽位）` : ''}`,
      hint: realDown.length
        ? `抓不到：${realDown.map((t) => t.scrapeUrl).slice(0, 3).join('、')}`
        : up ? '' : '一个目标都没抓到，看 prometheus.yml 的 targets 与面板端口。',
    };
  });

  // 8) Grafana
  const gf = settings.grafana || {};
  push('grafana', 'Grafana', async () => {
    if (!gf.enabled) return { status: 'warn', detail: '没启用嵌入', hint: '设置 → 监控嵌入 → 打开「嵌入 Grafana」' };
    // 探活顺序：本机回环 → lanUrl → url。
    // Grafana 由 tools/monitoring 的 compose 起在同一台机器上（network_mode: host），走回环最快，
    // 也不受它绑哪个地址影响（v0.29.118 起它只绑 127.0.0.1，lanUrl 那种局域网地址会连不上）。
    // 换到别的机器部署时，回环探不通会自然回落到 lanUrl / url。
    // 不走公网主机名当首选：那一枪要穿过 Cloudflare，3 秒经常不够（v0.29.18 前就是这样反复报超时）。
    const cands = ['http://127.0.0.1:3000', trimUrl(gf.lanUrl), trimUrl(gf.url)]
      .filter((u, i, a) => u && a.indexOf(u) === i);
    if (!cands.length) return { status: 'warn', detail: '没配地址' };
    let base = '';
    let r = null;
    let lastErr = null;
    for (const c of cands) {
      try { r = await fetchText(`${c}/api/health`, 6000); base = c; break; } catch (e) { lastErr = e; }
    }
    if (!r) {
      const to = /abort|timeout/i.test(String((lastErr && lastErr.message) || lastErr));
      return { status: 'warn', detail: `${cands[0]} → ${to ? '6 秒没响应（可能只是慢）' : String((lastErr && lastErr.message) || lastErr)}`,
        hint: to ? '体检走的是面板本机出口；如果一直超时，看 Grafana 是不是正在重启。' : '' };
    }
    let db = '';
    try { db = (JSON.parse(r.text) || {}).database || ''; } catch { /* 不是 JSON 就只看状态码 */ }
    const healthy = r.status === 200 && (!db || db === 'ok');
    return {
      status: healthy ? 'ok' : 'fail',
      detail: `${base} → HTTP ${r.status}${db ? ` · 数据库 ${db}` : ''}`,
      hint: healthy ? '' : 'Grafana 没起来或数据库没就绪；`docker logs cfp-grafana` 看原因。',
    };
  });

  // 9) 数据盘
  push('disk', '数据盘空间', async () => {
    const st = fs.statfsSync(DATA_DIR);
    const free = st.bavail * st.bsize;
    const total = st.blocks * st.bsize;
    const pct = total ? free / total : 1;
    const status = pct < 0.05 ? 'fail' : pct < 0.15 ? 'warn' : 'ok';
    return {
      status,
      detail: `剩余 ${kb(free)} / 共 ${kb(total)}（${Math.round(pct * 100)}%）`,
      hint: status === 'ok' ? '' : '审计与备份都写在数据盘上，满了会写不进去；清 audit/ 与 backups/ 里的老文件。',
    };
  });

  // 10) 状态文件可写 + 新鲜度
  push('state', '状态文件', async () => {
    const st = fs.statSync(STATE_FILE);
    const ageMin = Math.round((Date.now() - st.mtimeMs) / 60000);
    fs.accessSync(STATE_FILE, fs.constants.W_OK);
    // 「存在且可写」不够：内容坏掉时面板会带着默认配置起来，体检照样是绿的。
    let parseErr = '';
    try { JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) { parseErr = e.message; }
    // 备份新鲜度：真坏的那天，得有一份能用的备份兜底
    let bkCount = 0;
    let bkAgeH = null;
    try {
      let newest = 0;
      for (const f of fs.readdirSync(BACKUP_DIR)) {
        if (!f.endsWith('.json')) continue;
        bkCount += 1;
        try {
          const m = fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs || 0;
          if (m > newest) newest = m;
        } catch { /* 单份读不到不影响判断 */ }
      }
      if (newest) bkAgeH = Math.round((Date.now() - newest) / 3600000);
    } catch { /* 没有备份目录 */ }
    const bk = bkCount ? `最近备份 ${bkAgeH == null ? '?' : bkAgeH} 小时前（${bkCount} 份）` : '没有可用备份';
    if (parseErr) {
      return { status: 'fail', detail: `${path.basename(STATE_FILE)} 无法解析（${parseErr}）——面板会用默认配置起来，请立刻从备份恢复` };
    }
    const stale = bkAgeH != null && bkAgeH > 24 * 7;
    return {
      status: stale ? 'warn' : 'ok',
      detail: `${path.basename(STATE_FILE)} ${kb(st.size)} · ${ageMin} 分钟前改过 · 可解析 ✔ · ${bk}`,
    };
  });

  // 11) 访问日志：最近 10 分钟的噪音占比 + 访问行能回溯多久（趋势图的可用窗口）
  // 证书与域名到期：只读 certwatch 的缓存 —— 真正的网络请求由 leader 每 6 小时自己做，
  // 体检不该为用户点的那一下等 3 次 TLS 握手。缓存过期（> 12 小时没更新）就说一声。
  // 槽位与端口：同机双活最容易出岔子的是「端口被一个不响应的旧实例占着」。
  // 2026-12-03 真碰上一个残留的测试实例把单核跑满、/api/logs 完全不响应，
  // 而体检当时查不出来 —— 它只在 /proc 里留着一个 LISTEN 的端口。
  push('slots', '槽位与端口', async () => {
    const me = String(process.env.PORT || 8090);
    let slots = [];
    try { slots = require('./caddy').panelSlots().map(String); } catch { slots = []; }
    const listening = listenPorts();
    const notes = [];
    let status = 'ok';
    if (!listening.has(me)) {
      status = 'fail';
      notes.push(`本实例 :${me} 没有在监听（进程活着但端口没绑上）`);
    }
    for (const p of slots) {
      if (p === me || !listening.has(p)) continue;
      const mode = await probeSlot(p);
      if (mode) notes.push(`同机槽位 :${p} 在跑（${mode}）`);
      else {
        if (status === 'ok') status = 'warn';
        notes.push(`:${p} 有进程在听但不回 /api/slot-health —— 像遗留的旧实例`);
      }
    }
    const off = slots.filter((p) => p !== me && !listening.has(p));
    if (off.length) notes.push(`${off.map((x) => ':' + x).join('、')} 未监听`);
    if (!notes.length) notes.push(`本实例 :${me} 正常`);
    return {
      status,
      detail: notes.join('；'),
      hint: status === 'ok' ? ''
        : '遗留实例会一直占着端口、还可能把一个 CPU 核跑满；用 docker ps 找到不是当前版本的容器停掉即可。',
    };
  });

  push('cert', '证书与域名到期', async () => {
    const cw = require('./certwatch');
    const snap = cw.snapshot();
    if (!snap.at) {
      return { status: 'warn', detail: '还没检查过', hint: '监控 →「证书与域名到期」点「立即检查」，或等 leader 的 6 小时定时检查' };
    }
    const worst = cw.worstCert(snap.certs);
    const badDomains = snap.domains.filter((d) => d.daysLeft != null && d.daysLeft <= snap.warnDays);
    const certTxt = worst
      ? `边缘证书 ${worst.daysLeft} 天`
      : (snap.error ? `边缘证书查不到（${String(snap.error).slice(0, 40)}）` : '边缘证书自动续期（无到期日）');
    const domTxt = badDomains.length
      ? '；' + badDomains.map((d) => `${d.host} ${d.daysLeft} 天`).join('、')
      : (snap.domains.length ? `；${snap.domains.length} 个域名都还早` : '；域名到期表是空的');
    const days = Math.min(worst && worst.daysLeft != null ? worst.daysLeft : 9999, ...badDomains.map((d) => d.daysLeft), 9999);
    const stale = Date.now() - snap.at > 12 * 3600e3 ? '（这份是 ' + new Date(snap.at).toLocaleString() + ' 的，超过 12 小时没更新）' : '';
    if (days < 0) return { status: 'fail', detail: `${certTxt}${domTxt}${stale}`, hint: '已过期：Cloudflare SSL/TLS 里重新签发证书；域名去注册商续费' };
    if (days <= snap.failDays) return { status: 'fail', detail: `${certTxt}${domTxt}${stale}`, hint: '7 天内到期：先看 Cloudflare 的自动续期状态，域名去注册商确认续费' };
    if (days <= snap.warnDays) return { status: 'warn', detail: `${certTxt}${domTxt}${stale}`, hint: `不到 ${snap.warnDays} 天了，留意自动续期` };
    return { status: 'ok', detail: `${certTxt}${domTxt}${stale}` };
  });

  push('logs', '访问日志', async () => {
    let st;
    try { st = fs.statSync(ACCESS_LOG_FILE); } catch {
      return { status: 'ok', detail: '还没有访问日志（面板有流量后会自动出现）' };
    }
    const take = Math.min(st.size, 512 * 1024);
    const buf = Buffer.alloc(take);
    const fd = fs.openSync(ACCESS_LOG_FILE, 'r');
    try { fs.readSync(fd, buf, 0, take, Math.max(0, st.size - take)); } finally { fs.closeSync(fd); }
    const since = Date.now() - 10 * 60 * 1000;
    let access = 0, health = 0, oldest = 0, newest = 0;
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.includes('"logger":"')) continue;
      const m = line.match(/"ts":([\d.]+)/);
      const ts = m ? Number(m[1]) * 1000 : 0;
      const isAccess = line.includes('"logger":"http.log.access');
      const isHealth = line.includes('health_checker');
      if (!isAccess && !isHealth) continue;
      if (isAccess) {
        if (ts && (!oldest || ts < oldest)) oldest = ts;
        if (ts > newest) newest = ts;
      }
      if (!ts || ts < since) continue;                 // 只统计最近 10 分钟，历史噪音不算现状
      if (isAccess) access += 1; else health += 1;
    }
    const noise = access + health ? Math.round((health / (access + health)) * 100) : 0;
    const spanH = oldest && newest ? (newest - oldest) / 3600000 : 0;
    const status = health > 200 && noise >= 80 ? 'warn' : 'ok';
    return {
      status,
      detail: `最近 10 分钟：访问行 ${access} 条、健康检查 ${health} 条（噪音 ${noise}%）；访问行可回溯 ${spanH.toFixed(1)} 小时`,
      hint: status === 'ok' ? ''
        : '健康检查正在刷日志（两台面板同时在线时才会这样），趋势图能覆盖的窗口会缩水；滚动结束后自动恢复。',
    };
  });

  // 15) 告警回调令牌：面板生成的 token 与 alertmanager.yml 里那份是否一致
  // 不一致时 Alertmanager 发的每一个告警都会被面板 403 掉，而且面板只记一行日志、
  // Alertmanager 侧只当「对方收下了」——整条告警链会静默失效。
  push('hooktoken', '告警回调令牌一致', async () => {
    const yml = process.env.ALERTMANAGER_YML || '/monitoring/alertmanager.yml';
    if (!fs.existsSync(yml)) {
      return {
        status: 'skip',
        detail: '没挂载 alertmanager.yml，跳过比对',
        hint: '想让它自动比对：给面板容器加一行 -v "$PWD/tools/monitoring/alertmanager/alertmanager.yml:/monitoring/alertmanager.yml"（compose 与 tools/rolling-upgrade.sh 都要加）',
      };
    }
    let txt = '';
    try { txt = fs.readFileSync(yml, 'utf8'); } catch (e) {
      return { status: 'warn', detail: `读不到 ${yml}：${e.message}`, hint: '宿主机把这个文件 chown 1000:1000 就能读了' };
    }
    const m = txt.match(/\/api\/alerts\/hook\?token=([0-9a-f]{8,})/i);
    const mine = String(((settings.alerts || {}).hookToken) || '');
    if (!m) {
      return { status: 'warn', detail: 'yml 里没有回调 URL（webhook_configs.url）', hint: '设置 →「告警回调令牌」→「同步到 Alertmanager」会一并写进去' };
    }
    if (!mine) {
      return { status: 'warn', detail: '面板还没生成令牌', hint: '设置 →「告警回调令牌」点「生成 / 查看」，再点「同步到 Alertmanager」' };
    }
    if (m[1] === mine) return { status: 'ok', detail: `两边一致（${mine.slice(0, 8)}…）` };
    return {
      status: 'warn',
      detail: `不一致：yml ${m[1].slice(0, 8)}… / 面板 ${mine.slice(0, 8)}…`,
      hint: '现在 Alertmanager 发的告警会被面板 403 丢掉且不报错。设置 →「告警回调令牌」→「同步到 Alertmanager」一键对齐',
    };
  });

  // 恢复演练：备份「能不能恢复」只有真恢复过才知道。crontab 每周日跑
  // tools/restore-drill-cron.sh，它把结论写进 data/restore-drill.json，这里只读结论。
  // 没跑过、跑失败、超过 9 天没跑 —— 三种都值得黄/红：「备份存在」不等于「备份可用」。
  push('drill', '备份恢复演练', async () => {
    const f = path.join(DATA_DIR, 'restore-drill.json');
    let j = null;
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* 没有就是没跑过 */ }
    if (!j) {
      return { status: 'warn', detail: '还没有演练记录',
        hint: '装周更 cron（0 4 * * 0 /opt/cf-tunnel-panel/tools/restore-drill-cron.sh），或先手动跑一次 bash tools/restore-drill-cron.sh' };
    }
    const days = Math.floor((Date.now() - (Number(j.at) || 0)) / 86400000);
    if (!j.ok) {
      return { status: 'fail', detail: `演练失败（退出码 ${j.code}）：${String(j.tail || '').slice(0, 160)}`,
        hint: '备份可能是坏的。目标机上 tar tzf 确认包完整，再手动跑 bash tools/restore-drill.sh --keep 看哪条断言红了' };
    }
    if (days > 9) {
      return { status: 'warn', detail: `上次演练是 ${days} 天前（周更漏了）`,
        hint: '看 crontab 是否还在、data/logs/restore-drill.log 有没有报错' };
    }
    return { status: 'ok', detail: `${days} 天前演练通过（${Number(j.durSec) || 0} 秒）` };
  });

  const checks = await Promise.all(tasks);             // 顺序与上面声明一致

  const fail = checks.filter((c) => c.status === 'fail').length;
  const warn = checks.filter((c) => c.status === 'warn').length;
  const skip = checks.filter((c) => c.status === 'skip').length;
  const role = ctx.role || 'leader';
  return { ok: fail === 0, fail, warn, skip, role, total: checks.length, checkedAt: Date.now(), checks };
}

/* ---------------- 结果留痕：手动跑和定时跑都写这里 ---------------- */
const STORE_DIR = path.join(DATA_DIR, 'selfcheck');
const LAST_FILE = path.join(STORE_DIR, 'last.json');
const HIST_FILE = path.join(STORE_DIR, 'history.jsonl');
const KEEP = 300;          // 条数上限：每 5 分钟一条 → 300 条约等于 25 小时，够「最近 24 小时」聚合
const RETAIN_DAYS = 7;     // 天数上限：跑得少也不该把两个月前的记录留着
const HIST_MAX_BYTES = 256 * 1024;                      // 超过就裁剪（正常一条 ~300B，200 条 ~60KB）
const REC_MAX_BYTES = 2 * 1024;                         // 单条记录上限
const LINE_MAX_BYTES = 8 * 1024;                        // 比这更长的行视为损坏（曾出现 200MB 的爆炸行）

const clip = (v, n) => { const t = String(v == null ? '' : v); return t.length > n ? t.slice(0, n) + '…' : t; };

/**
 * 从文件尾部倒着读，凑够 n 行就停。
 * 不用 readFileSync 整读：历史上曾有一个 360MB 的 history.jsonl，
 * 整读+整写把事件循环卡了 20 秒，接口直接挂死。
 */
/**
 * /proc/net/tcp{,6} 里状态 0A 的就是 LISTEN。三容器都是 --network host，
 * 所以这里读到的是宿主机的监听表（容器的 PID 命名空间看不到宿主进程，但端口看得到）。
 */
function listenPorts() {
  const out = new Set();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let txt = '';
    try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of txt.split('\n').slice(1)) {
      const c = line.trim().split(/\s+/);
      if (c.length < 4 || c[3] !== '0A') continue;
      const hex = String(c[1]).split(':').pop();
      const port = parseInt(hex, 16);
      if (port) out.add(String(port));
    }
  }
  return out;
}

/** 探一个槽位端口是不是活的面板实例；返回 'leader' / 'standby' / null（不响应或不是面板） */
function probeSlot(port, ms = 2500) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const req = http.get({ host: '127.0.0.1', port, path: '/api/slot-health', timeout: ms, headers: { host: '127.0.0.1' } }, (res) => {
        let b = '';
        res.on('data', (c) => { if (b.length < 4096) b += c; });
        res.on('end', () => {
          try {
            const d = JSON.parse(b);
            fin(d && (d.mode === 'leader' || d.mode === 'standby') ? d.mode : null);
          } catch { fin(null); }
        });
      });
      req.on('timeout', () => { req.destroy(); fin(null); });
      req.on('error', () => fin(null));
    } catch { fin(null); }
  });
}

function tailLines(file, n, maxBytes = 4 * 1024 * 1024) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    let window = Math.min(size, 64 * 1024);
    for (;;) {
      const start = Math.max(0, size - window);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      const parts = buf.toString('utf8').split('\n');
      if (start > 0) parts.shift();                     // 起始处大概率是半行，丢掉
      const lines = parts.filter(Boolean);
      if (lines.length > n || start === 0 || window >= maxBytes) return lines.slice(-n);
      window = Math.min(window * 2, maxBytes);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function parseLine(line) {
  if (line.length > LINE_MAX_BYTES) return null;        // 损坏行直接忽略
  try {
    const x = JSON.parse(line);
    return x && typeof x === 'object' ? x : null;
  } catch { return null; }
}

function trimHist() {
  try {
    const oldest = Date.now() - RETAIN_DAYS * 86400e3;
    const keep = tailLines(HIST_FILE, KEEP).map(parseLine).filter(Boolean)
      .filter((x) => atMs(x && x.at) >= oldest)      // 双闸：既不超过 300 条，也不超过 7 天
      .slice(-KEEP);
    const tmp = HIST_FILE + '.tmp';
    fs.writeFileSync(tmp, keep.map((x) => JSON.stringify(x)).join('\n') + (keep.length ? '\n' : ''));
    fs.renameSync(tmp, HIST_FILE);
  } catch { /* 裁剪失败不影响体检本身 */ }
}

function persist(result, scope = 'all') {
  try {
    fs.mkdirSync(STORE_DIR, { recursive: true });
    const rec = {
      at: result.checkedAt || Date.now(),
      scope: scope === 'quick' ? 'quick' : 'all',
      ok: result.ok, fail: result.fail, warn: result.warn, skip: result.skip || 0, total: result.total,
      bad: (result.checks || []).filter((c) => c.status === 'fail')
        .slice(0, 8)
        .map((c) => ({ id: clip(c.id, 40), name: clip(c.name, 60), detail: clip(c.detail, 200) })),
    };
    fs.writeFileSync(LAST_FILE, JSON.stringify(rec));

    let line = JSON.stringify(rec);
    if (line.length > REC_MAX_BYTES) {                  // 兜底：异常大的记录退化成摘要
      line = JSON.stringify({ at: rec.at, ok: rec.ok, fail: rec.fail, warn: rec.warn, skip: rec.skip, total: rec.total,
        bad: rec.bad.slice(0, 1).map((x) => ({ id: x.id, name: x.name, detail: clip(x.detail, 80) })) });
    }
    fs.appendFileSync(HIST_FILE, line + '\n');          // 追加是 O(1)，不再整文件重写
    try { if (fs.statSync(HIST_FILE).size > HIST_MAX_BYTES) trimHist(); } catch { /* 忽略 */ }
    return rec;
  } catch {
    return null;                                        // 留痕失败不该影响体检本身
  }
}

/** 留痕文件的概况：给「设置 → 关于」和体检卡显示占用/最老一条，避免又长成 360MB 那种事故 */
function storeInfo() {
  let bytes = 0, count = 0, oldestAt = 0;
  try { bytes = fs.statSync(HIST_FILE).size; } catch (e) { bytes = 0; }
  try {
    const rows = history(KEEP);
    count = rows.length;
    const last = rows[rows.length - 1];
    if (last) oldestAt = atMs(last.at);
  } catch (e) { /* 读不到就当 0 */ }
  return { bytes, count, keep: KEEP, maxBytes: HIST_MAX_BYTES, retainDays: RETAIN_DAYS, oldestAt };
}

function lastResult() {
  try { return JSON.parse(fs.readFileSync(LAST_FILE, 'utf8')); } catch { return null; }
}

/** 记录里的 at 是毫秒时间戳（v0.29.12 起），老/手工数据可能是 ISO 串，两种都认 */
function atMs(v) {
  if (typeof v === 'number') return v;
  const n = Number(v);
  if (Number.isFinite(n) && n > 1e12) return n;
  return Date.parse(v) || 0;
}

/** 把一段历史记录按检查项聚合：窗口内哪些项出过问题、各几次、最后一次的说明 */
function fails(items, nowMs = Date.now()) {
  const map = new Map();
  for (const h of items || []) {
    // 只统计全量体检：快速模式跳过出口探测，把它的「失败」混进来会让人以为出口真的挂了
    if (h && h.scope === 'quick') continue;
    const at = atMs(h && h.at);
    if (!at || at > nowMs) continue;
    for (const b of (h.bad || [])) {
      if (!b || !b.id) continue;
      const cur = map.get(b.id) || { id: b.id, name: b.name || b.id, count: 0, lastAt: 0, lastDetail: '' };
      cur.count += 1;
      if (at >= cur.lastAt) { cur.lastAt = at; cur.lastDetail = String(b.detail || '').slice(0, 200); cur.name = b.name || cur.name; }
      map.set(b.id, cur);
    }
  }
  return [...map.values()]
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt)
    .map((x) => ({ ...x, lastAt: x.lastAt ? new Date(x.lastAt).toISOString() : '' }));
}

function history(n = 20) {
  const limit = Math.max(1, Math.min(KEEP, Number(n) || 20));
  try {
    return tailLines(HIST_FILE, limit).map(parseLine).filter(Boolean).slice(-limit).reverse();
  } catch { return []; }
}

module.exports = { CHECK_IDS, fails, history, lastResult, persist, runChecks, storeInfo };
