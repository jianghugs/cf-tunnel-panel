'use strict';
/**
 * cf 相关路由（C8 拆分自 src/server.js，块内逻辑逐行未改）。
 * 公共依赖统一在 ./_deps.js（十份样板合并后的唯一一份）。
 */
const web = require('../core/web');
const {
  path,
  auditRecord,
  log,
  readBody,
  sendJson,
  newTunnel,
  saveState,
  state,
  clientIpOf,
  login,
  ident,
  applyTunnelFields,
  publicTunnels,
  startTunnel,
  coloOf,
  getV4,
  cfApi,
  dns,
  http,
  authOf,
} = require('./_deps');
const certwatch = require('../core/certwatch');
const { cfZones, zoneOfHost, zoneIdForHost } = require('../core/integrations');

/**
 * CF 侧 ingress 的短缓存。
 * 为什么需要：面板以前只能「加/删公共主机名」，改不了已有那条的 Service ——
 * 于是出现「域名指到 8091(whoami)、面板里怎么调都不生效」这种只能去 Cloudflare 后台改的死角。
 * 这个缓存供 /api/cf/ingress 一次列全所有命名隧道的 hostname → service。
 */
const INGRESS_TTL = 20 * 1000;
let _ingressMemo = { at: 0, data: null };

/** /api/cf/certs 的短缓存：证书到期是按「天」变的，5 分钟足够；zoneId 换了立刻失效 */
const CERTS_TTL = 5 * 60 * 1000;
let _certsMemo = { at: 0, zoneId: '', data: null };
let _certsRefreshing = false;


async function handle(p, req, res, url) {
  const cfIngress = p.match(/^\/api\/cf\/tunnels\/([0-9a-fA-F-]{36})\/ingress$/);
  if (cfIngress && req.method === 'GET') {
    try {
      const cf = state.settings.cf || {};
      if (!cf.accountId) throw new Error('还没填 Account ID（设置 → Cloudflare API）');
      const r = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${cfIngress[1]}/configurations`);
      const cfg = (r && r.config) || {};
      const ingress = (cfg.ingress || []).filter((x) => x && x.hostname);
      return sendJson(res, 200, { ok: true, ingress, raw: cfg });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // CF 侧 ingress：每条隧道各自指向哪些 hostname、指向哪个端口。
  // v0.29.175：默认只拉「面板里在用的隧道」（tokenTunnelId），且并发拉 configurations ——
  // 原来串行遍历账号下全部 9 条 CF 隧道（含 vps-01 上 6 条无关隧道），冷请求要 10~20 秒，
  // 隧道页加载它时浏览器/用户等不及取消，access.log 里出现了 4 次 499。带 ?all=1 仍返回全量。
  if (p === '/api/cf/ingress' && req.method === 'GET') {
    try {
      const cf = state.settings.cf || {};
      if (!cf.accountId) throw new Error('还没填 Account ID（设置 → Cloudflare API）');
      const sp = url && url.searchParams;
      const nocache = sp && sp.get('nocache');
      const all = sp && sp.get('all') === '1';
      const mineIds = new Set((state.tunnels || []).map((t) => String(t && t.tokenTunnelId || '')).filter(Boolean));
      const memoKey = all ? 'all' : 'mine';
      if (!nocache && _ingressMemo.data && _ingressMemo.key === memoKey && Date.now() - _ingressMemo.at < INGRESS_TTL) {
        return sendJson(res, 200, Object.assign({ ok: true, cached: true }, _ingressMemo.data));
      }
      const list = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel?is_deleted=false`);
      const targets = (list || []).filter((t) => t && t.id && (all || mineIds.has(t.id)));
      const out = await Promise.all(targets.map(async (t) => {
        let ingress = [];
        try {
          const r = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${t.id}/configurations`);
          const cfg = (r && r.config) || {};
          ingress = (cfg.ingress || [])
            .filter((x) => x && x.hostname)
            .map((x) => ({ hostname: String(x.hostname).toLowerCase(), service: String(x.service || ''), path: String(x.path || '') }));
        } catch (e) { ingress = []; }
        return { id: t.id, name: t.name, status: t.status, ingress };
      }));
      const data = { tunnels: out };
      _ingressMemo = { at: Date.now(), key: memoKey, data };
      return sendJson(res, 200, Object.assign({ ok: true }, data));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // 改某条公共主机名的 Service —— 这就是以前只能去 Cloudflare 后台改的那一步
  if (/^\/api\/cf\/tunnels\/[0-9a-fA-F-]{36}\/ingress\/service$/.test(p) && req.method === 'POST') {
    try {
      const tid = p.split('/')[4];
      const body = await readBody(req);
      const cf = state.settings.cf || {};
      if (!cf.accountId) throw new Error('还没填 Account ID（设置 → Cloudflare API）');
      const hostname = String(body.hostname || '').trim().toLowerCase();
      const service = String(body.service || '').trim();
      if (!hostname) throw new Error('要改哪个域名？');
      if (!/^(https?:\/\/[^\s]+|http_status:\d{3}|tcp:\/\/[^\s]+|unix:[^\s]+)$/.test(service)) {
        throw new Error('Service 要写成 http://127.0.0.1:8080 这种形式（或 http_status:404）');
      }
      const cur = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tid}/configurations`);
      const cfg = Object.assign({}, (cur && cur.config) || {});
      const ingress = Array.isArray(cfg.ingress) ? cfg.ingress.slice() : [];
      const hit = ingress.find((x) => x && String(x.hostname || '').toLowerCase() === hostname);
      if (!hit) throw new Error(`这条隧道的 ingress 里没有 ${hostname}`);
      const before = String(hit.service || '');
      if (before === service) return sendJson(res, 200, { ok: true, hostname, before, service, changed: false });
      hit.service = service;
      cfg.ingress = ingress;
      await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tid}/configurations`, { method: 'PUT', body: { config: cfg } });
      _ingressMemo = { at: 0, data: null };
      log(`隧道 ${tid.slice(0, 8)} 的公共主机名 ${hostname} 指向改为 ${service}（原 ${before}）`, 'panel');
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '修改隧道公共主机名指向', target: `${hostname} → ${service}` });
      return sendJson(res, 200, { ok: true, hostname, before, service, changed: true });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (/^\/api\/cf\/tunnels\/[0-9a-fA-F-]{36}\/hostnames$/.test(p) && req.method === 'POST') {
    try {
      const tid = p.split('/')[4];
      const body = await readBody(req);
      const cf = state.settings.cf || {};
      if (!cf.accountId) throw new Error('还没填 Account ID（设置 → Cloudflare API）');
      const hostname = String(body.hostname || '').trim().toLowerCase();
      if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(hostname)) throw new Error('域名格式不对，例如 app.example.com');
      const service = String(body.service || '').trim();
      if (!/^(https?:\/\/|ssh:\/\/|tcp:\/\/)[^\s]{1,300}$/i.test(service)) {
        throw new Error('上游要写成 http://127.0.0.1:8080 / ssh://localhost:22 这样的完整地址');
      }
      const cur = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tid}/configurations`);
      const cfg = Object.assign({}, (cur && cur.config) || {});
      const ingress = Array.isArray(cfg.ingress) && cfg.ingress.length ? cfg.ingress.slice() : [{ service: 'http_status:404' }];
      if (ingress.some((x) => x && String(x.hostname || '').toLowerCase() === hostname)) {
        throw new Error(`这条隧道已经有 ${hostname} 了；要改就删掉再加`);
      }
      // 兜底规则（没有 hostname 的那条）必须在最后，否则它会把后面的全吃掉
      let tail = ingress.filter((x) => !x.hostname);
      if (!tail.length) tail = [{ service: 'http_status:404' }];
      const head = ingress.filter((x) => x.hostname);
      const next = [...head, { hostname, service }, ...tail];
      cfg.ingress = next;
      await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tid}/configurations`, { method: 'PUT', body: { config: cfg } });
      let dns = null;
      if (body.addDns !== false) {
        try {
          const zid = await zoneIdForHost(hostname);
          dns = await cfApi(`/zones/${zid}/dns_records`, {
            method: 'POST',
            body: { type: 'CNAME', name: hostname, content: `${tid}.cfargotunnel.com`, proxied: true, comment: 'created by cf-tunnel-panel' },
          }).catch((e) => ({ error: e.message }));
        } catch (e) { dns = { error: e.message }; }
      }
      log(`隧道 ${tid.slice(0, 8)} 新增公共主机名 ${hostname} → ${service}`, 'panel');
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '新增隧道公共主机名', target: `${hostname} → ${service}` });
      return sendJson(res, 200, { ok: true, hostname, service, dns, ingress: head.concat({ hostname, service }) });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (/^\/api\/cf\/tunnels\/[0-9a-fA-F-]{36}\/hostnames\/delete$/.test(p) && req.method === 'POST') {
    try {
      const tid = p.split('/')[4];
      const body = await readBody(req);
      const cf = state.settings.cf || {};
      if (!cf.accountId) throw new Error('还没填 Account ID');
      const hostname = String(body.hostname || '').trim().toLowerCase();
      if (!hostname) throw new Error('要删哪个域名？');
      const cur = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tid}/configurations`);
      const cfg = Object.assign({}, (cur && cur.config) || {});
      const ingress = Array.isArray(cfg.ingress) ? cfg.ingress : [];
      const next = ingress.filter((x) => String(x.hostname || '').toLowerCase() !== hostname);
      cfg.ingress = next.length ? next : [{ service: 'http_status:404' }];
      await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tid}/configurations`, { method: 'PUT', body: { config: cfg } });
      let dns = null;
      if (body.removeDns !== false) {
        try {
          const zid = await zoneIdForHost(hostname);
          const rec = await cfApi(`/zones/${zid}/dns_records?name=${encodeURIComponent(hostname)}`).catch(() => null);
          const hit = rec && Array.isArray(rec) ? rec.find((r) => r.type === 'CNAME' && /cfargotunnel\.com$/.test(r.content)) : null;
          if (hit) dns = await cfApi(`/zones/${zid}/dns_records/${hit.id}`, { method: 'DELETE' }).catch((e) => ({ error: e.message }));
        } catch (e) { dns = { error: e.message }; }
      }
      log(`隧道 ${tid.slice(0, 8)} 删除公共主机名 ${hostname}`, 'panel');
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '删除隧道公共主机名', target: hostname });
      return sendJson(res, 200, { ok: true, hostname, dns });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (p === '/api/cf/tunnels' && req.method === 'GET') {
    try {
      const cf = state.settings.cf || {};
      if (!cf.accountId) throw new Error('还没填 Account ID（设置卡「Cloudflare API」里填）');
      const list = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel?is_deleted=false`);
      return sendJson(res, 200, {
        ok: true,
        tunnels: (list || []).map((t) => ({ id: t.id, name: t.name, status: t.status, createdAt: t.created_at, connections: (t.connections || []).length })),
      });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (p === '/api/cf/tunnels' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const cf = state.settings.cf || {};
      if (!cf.accountId) throw new Error('还没填 Account ID');
      const name = String(body.name || '').trim();
      if (!/^[\w.-]{1,60}$/.test(name)) throw new Error('隧道名只能包含字母数字和 . _ -，最长 60');
      const tun = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel`, { method: 'POST', body: { name, config_src: 'cloudflare' } });
      const token = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tun.id}/token`).catch(() => '');
      let dns = null;
      const hostname = String(body.hostname || '').trim();
      if (hostname) {
        try {
          const zid = await zoneIdForHost(hostname);
          dns = await cfApi(`/zones/${zid}/dns_records`, {
            method: 'POST',
            body: { type: 'CNAME', name: hostname, content: `${tun.id}.cfargotunnel.com`, proxied: true, comment: 'created by cf-tunnel-panel' },
          }).catch((e) => ({ error: e.message }));
        } catch (e) { dns = { error: e.message }; }
      }
      let localId = null;
      if (body.addLocal && token) {
        const t = applyTunnelFields(newTunnel(), { name, mode: 'named', token, publicHostname: hostname });
        state.tunnels.push(t);
        saveState('cf-tunnel-add');
        if (t.enabled) startTunnel(t.id);
        localId = t.id;
      }
      return sendJson(res, 200, { ok: true, tunnel: tun, token: token ? '已获取' : '获取失败（可在 Cloudflare 后台复制）', dns, localId });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  // 一键新建出口：建隧道 → 拿 token → 写 ingress（公共主机名）→ 建 CNAME → 可选落成本机出口
  if (p === '/api/cf/tunnels/quick' && req.method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch { body = {}; }
    const cf = state.settings.cf || {};
    const steps = [];
    const step = (name, ok2, detail) => { steps.push({ name, ok: ok2, detail: detail || '' }); return ok2; };
    const hostname = String(body.hostname || '').trim().toLowerCase();
    const service = String(body.service || 'http://127.0.0.1:8080').trim();
    const name = String(body.name || '').trim() || `panel-${Math.random().toString(16).slice(2, 8)}`;
    const dry = !!body.dry;
    if (!/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(hostname) || hostname.indexOf('.') < 1) {
      return sendJson(res, 400, { ok: false, error: '公共主机名要写完整域名，例如 dsh2.example.com', steps });
    }
    if (!/^(https?|ssh|tcp|rdp):\/\/[^\s]+$/.test(service)) return sendJson(res, 400, { ok: false, error: '上游要带协议，例如 http://127.0.0.1:8080', steps });
    if (!dry && !cf.accountId) return sendJson(res, 400, { ok: false, error: '还没填 Account ID（设置 → Cloudflare API）', steps });
    if (!dry && !cf.token) return sendJson(res, 400, { ok: false, error: '还没填 API Token（设置 → Cloudflare API）', steps });
    if (dry) {
      return sendJson(res, 200, {
        ok: true, dry: true, name, hostname, service,
        plan: [
          { step: 1, api: `POST /accounts/${cf.accountId || '<账户>'}/cfd_tunnel`, note: `建隧道「${name}」（config_src=cloudflare）` },
          { step: 2, api: `GET /accounts/${cf.accountId || '<账户>'}/cfd_tunnel/<id>/token`, note: '拿隧道 token（写进本机出口）' },
          { step: 3, api: `PUT /accounts/${cf.accountId || '<账户>'}/cfd_tunnel/<id>/configurations`, note: `ingress: ${hostname} → ${service}，末尾留 http_status:404` },
          { step: 4, api: 'POST /zones/<按域名匹配的 zone>/dns_records', note: `CNAME ${hostname} → <id>.cfargotunnel.com（proxied）` },
          { step: 5, api: '(local)', note: body.addLocal ? '把这套写进本机出口并启动 cloudflared' : '只建云端，不动本机' },
        ],
      });
    }
    try {
      const tun = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel`, { method: 'POST', body: { name, config_src: 'cloudflare' } });
      step('1. 建隧道', true, `${name} · ${tun.id}`);
      let token = '';
      try { token = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tun.id}/token`); step('2. 取 token', true, token.slice(0, 12) + '…'); } catch (e) { step('2. 取 token', false, e.message); }
      let ingressOk = false;
      try {
        const cur = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tun.id}/configurations`).catch(() => ({ config: {} }));
        const curIngress = (cur && cur.config && Array.isArray(cur.config.ingress)) ? cur.config.ingress.slice() : [];
        const rest = curIngress.filter((x) => x && x.hostname && !/cfargotunnel|http_status/.test(String(x.service)));
        const tail = curIngress.filter((x) => x && !x.hostname);
        const next = rest.concat([{ hostname, service }], tail.length ? tail : [{ service: 'http_status:404' }]);
        await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tun.id}/configurations`, { method: 'PUT', body: { config: { ingress: next } } });
        ingressOk = true;
        step('3. 写公共主机名', true, `${hostname} → ${service}（共 ${next.length} 条 ingress）`);
      } catch (e) { step('3. 写公共主机名', false, e.message); }
      let dnsId = null;
      try {
        const zid = await zoneIdForHost(hostname);
        const dns = await cfApi(`/zones/${zid}/dns_records`, { method: 'POST', body: { type: 'CNAME', name: hostname, content: `${tun.id}.cfargotunnel.com`, proxied: true, comment: 'created by cf-tunnel-panel' } });
        dnsId = dns.id; step('4. 建 CNAME', true, hostname);
      } catch (e) { step('4. 建 CNAME', false, e.message); }
      let localId = null;
      if (body.addLocal !== false && token) {
        const t = applyTunnelFields(newTunnel(), { name, mode: 'named', token, publicHostname: hostname, origin: service.startsWith('http') ? 'http://127.0.0.1:8080' : 'http://127.0.0.1:8080' });
        state.tunnels.push(t);
        saveState('cf-tunnel-quick');
        if (t.enabled) startTunnel(t.id);
        localId = t.id;
        step('5. 加本机出口', true, `${name}（已启动）`);
      } else {
        step('5. 加本机出口', true, '跳过（只建云端）');
      }
      const url = `https://${hostname}`;
      let publicStatus = null;
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        try {
          const rr = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(6000) });
          publicStatus = rr.status;
          if (rr.status < 500) break;
        } catch (e) {
          // 本机没有 v6 出口时 fetch 会假失败，再兜一次 IPv4（见 core/httpv4.js）
          try {
            const v4 = await getV4(url, { timeout: 6000 });
            publicStatus = v4.status;
            if (v4.status < 500) break;
          } catch (e2) { publicStatus = 'x'; }
        }
      }
      step('6. 公网自测', publicStatus && publicStatus !== 'x', publicStatus ? `${url} → ${publicStatus}` : `${url} 暂时连不上（DNS 可能还要 1~2 分钟）`);
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '一键新建出口', target: `${name} → ${hostname}` });
      return sendJson(res, 200, { ok: ingressOk && !!localId, name, tunnelId: tun.id, hostname, service, dnsId, localId, steps, url, publicStatus });
    } catch (e) {
      step('失败', false, e.message);
      return sendJson(res, 400, { ok: false, error: e.message, steps });
    }
  }
  const cdm = p.match(/^\/api\/cf\/tunnels\/([\w-]+)\/delete$/);

  // 清 Cloudflare 边缘缓存：不传 urls = 清空整个域名
  if (p === '/api/cf/cache/purge' && req.method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch { body = {}; }
    try {
      const zone = (state.settings.cf || {}).zoneId;
      if (!zone) throw new Error('还没填 Zone ID（设置 → Cloudflare API）');
      const urls = Array.isArray(body.urls) ? body.urls.filter((u) => /^https?:\/\//.test(String(u))).slice(0, 30) : [];
      const payload = urls.length ? { files: urls } : { purge_everything: true };
      const r = await cfApi(`/zones/${zone}/purge_cache`, { method: 'POST', body: payload });
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '清理 Cloudflare 缓存', target: urls.length ? `${urls.length} 个 URL` : '整个域名' });
      log(urls.length ? `已清理 ${urls.length} 个 URL 的边缘缓存` : '已清空整个域名的边缘缓存', 'panel');
      return sendJson(res, 200, { ok: true, purged: urls.length ? urls.length : 'all', result: (r && r.result) || null });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // 读 / 建「缓存静态资源」这条 Cache Rule（/assets/* 边缘缓存 1 天，其余不缓存）
  if (p === '/api/cf/cache/rule' && req.method === 'GET') {
    try {
      const zone = (state.settings.cf || {}).zoneId;
      if (!zone) throw new Error('还没填 Zone ID（设置 → Cloudflare API）');
      const r = await cfApi(`/zones/${zone}/rulesets/phases/http_request_cache_settings/entrypoint`);
      const rules = (((r && r.rules) || [])).map((x) => ({ id: x.id, description: x.description, enabled: x.enabled, expression: x.expression }));
      return sendJson(res, 200, { ok: true, rules });
    } catch (e) {
      return sendJson(res, 200, { ok: false, rules: [], error: e.message });
    }
  }
  if (p === '/api/cf/cache/rule' && req.method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch { body = {}; }
    try {
      const zone = (state.settings.cf || {}).zoneId;
      if (!zone) throw new Error('还没填 Zone ID（设置 → Cloudflare API）');
      const desc = 'cf-tunnel-panel: cache /assets/* at the edge';
      let cur = null;
      try { const g = await cfApi(`/zones/${zone}/rulesets/phases/http_request_cache_settings/entrypoint`); cur = g || null; } catch { cur = null; }
      const rules = ((cur && cur.rules) || []).filter((x) => x.description !== desc);
      if (body.enable !== false) {
        rules.push({
          description: desc,
          expression: '(starts_with(http.request.uri.path, "/assets/"))',
          action: 'set_cache_settings',
          action_parameters: { cache: true, edge_ttl: { mode: 'override_origin', default: 86400 }, browser_ttl: { mode: 'respect_origin' } },
          enabled: true,
        });
      }
      const r = cur
        ? await cfApi(`/zones/${zone}/rulesets/${cur.id}`, { method: 'PUT', body: { rules } })
        : await cfApi(`/zones/${zone}/rulesets/phases/http_request_cache_settings/entrypoint`, { method: 'PUT', body: { rules } });
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: body.enable === false ? '关闭静态资源缓存规则' : '开启静态资源缓存规则', target: zone });
      log(body.enable === false ? '已关闭静态资源缓存规则' : '已开启静态资源缓存规则（/assets/* 边缘 1 天）', 'panel');
      return sendJson(res, 200, { ok: true, rules: ((r && r.rules) || []).length });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message + '（这个操作需要 Token 带 Zone → Cache Rules → Edit 权限，也可以在 Cloudflare 后台手动建）' });
    }
  }

  // 缓存预热：按当前代码指纹把关键资源在边缘拉一遍（清缓存后立刻有热数据）
  if (p === '/api/cf/cache/warm' && req.method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch { body = {}; }
    try {
      const r = await warmCache({
        host: body.host, paths: body.paths,
        fwdHost: req.headers['x-forwarded-host'], rawHost: req.headers.host,
      });
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '预热边缘缓存', target: `${r.base} · 成功 ${r.good.length}/${r.out.length}` });
      log(`缓存预热：${r.base} → 成功 ${r.good.length}/${r.out.length}，HIT ${r.hit}`, 'panel');
      return sendJson(res, 200, {
        ok: true, host: r.base, version: r.v, hit: r.hit, total: r.out.length,
        okCount: r.good.length, badCount: r.bad.length, bad: state.warm.bad, results: r.out,
      });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (p === '/api/cf/verify' && req.method === 'GET') {
    try {
      const cf = state.settings.cf || {};
      if (!cf.token) throw new Error('还没填 Cloudflare API Token（设置卡「Cloudflare API」里填）');
      const out = { ok: true, token: '', accounts: [], zones: [] };
      let verifyErr = '';
      try { await cfApi('/user/tokens/verify'); out.token = '有效'; }
      catch (e) { verifyErr = e.message; }
      try { out.accounts = (await cfApi('/accounts?per_page=50') || []).map((a) => ({ id: a.id, name: a.name })); } catch {}
      try { out.zones = (await cfApi('/zones?per_page=50') || []).map((z) => ({ id: z.id, name: z.name, status: z.status })); } catch {}
      if (!out.token) {
        out.token = (out.accounts.length || out.zones.length)
          ? '有效（这个 token 不能调 /user/tokens/verify，但账号和域名都读到了，够用）'
          : '无效：' + verifyErr;
      }
      if (!out.accounts.length && !out.zones.length) out.ok = false;
      out.suggest = {
        accountId: (cf.accountId || (out.accounts[0] && out.accounts[0].id) || ''),
        zoneId: (cf.zoneId || (out.zones[0] && out.zones[0].id) || ''),
      };
      return sendJson(res, 200, out);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  {
    const m = p.match(/^\/api\/cf\/tunnels\/([\w-]+)$/);
    if (m && req.method === 'GET') {
      try {
        const cf = state.settings.cf || {};
        if (!cf.accountId) throw new Error('还没填 Account ID');
        const t = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${m[1]}`);
        return sendJson(res, 200, {
          ok: true,
          tunnel: {
            id: t.id,
            name: t.name,
            status: t.status,
            createdAt: t.created_at,
            connections: (t.connections || []).map((c) => ({ colo: c.colo_name, id: c.id, client: c.client_version, opened: c.opened_at })),
          },
        });
      } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
    }
    const mt = p.match(/^\/api\/cf\/tunnels\/([\w-]+)\/token$/);
    if (mt && req.method === 'POST') {
      try {
        const cf = state.settings.cf || {};
        if (!cf.accountId) throw new Error('还没填 Account ID');
        const token = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${mt[1]}/token`);
        return sendJson(res, 200, { ok: true, token });
      } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
    }
  }
  if (p === '/api/cf/certs' && req.method === 'GET') {
    try {
      const cf = state.settings.cf || {};
      if (!cf.zoneId) throw new Error('还没填 Zone ID（设置卡里点「验证 token」可以自动带出来）');
      // 证书收集 + TLS 握手实测搬到 src/core/certwatch.js：看门狗每 6 小时也要查同一份东西，
      // 逻辑只能有一份（两边各写一遍，迟早会一边修了另一边没修）。
      // 5 分钟 memo：collectCerts 要打一趟 Cloudflare API（约 0.8 秒）+ 可能几次 TLS 握手，
      // 而证书到期是按天变的 —— 来回切几次页面没必要每次重算。要强制刷新走 /api/certwatch/check。
      if (_certsMemo.data && _certsMemo.zoneId === cf.zoneId && Date.now() - _certsMemo.at < CERTS_TTL) {
        return sendJson(res, 200, { ok: true, zoneId: cf.zoneId, certs: _certsMemo.data, cachedAt: _certsMemo.at });
      }
      // 过期了但手里还有旧数据：先给旧值、后台补一次（stale-while-revalidate）。
      // 不改的话，过期那一瞬间恰好点进来的访客要吃 1.5 秒（collectCerts 要打 Cloudflare API），
      // 而证书到期是按天变的，几分钟的旧值对「还剩多少天」毫无影响。
      if (_certsMemo.data && _certsMemo.zoneId === cf.zoneId) {
        const old = _certsMemo.data, oldAt = _certsMemo.at;
        if (!_certsRefreshing) {
          _certsRefreshing = true;
          setImmediate(() => {
            certwatch.collectCerts()
              .then((c) => { _certsMemo = { at: Date.now(), zoneId: cf.zoneId, data: c }; })
              .catch(() => {})
              .then(() => { _certsRefreshing = false; });
          });
        }
        return sendJson(res, 200, { ok: true, zoneId: cf.zoneId, certs: old, cachedAt: oldAt, stale: true });
      }
      const certs = await certwatch.collectCerts();
      _certsMemo = { at: Date.now(), zoneId: cf.zoneId, data: certs };
      return sendJson(res, 200, { ok: true, zoneId: cf.zoneId, certs, cachedAt: _certsMemo.at });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (p === '/api/cf/dns' && req.method === 'GET') {
    try {
      const cf = state.settings.cf || {};
      const name = url.searchParams.get('name') || '';
      const zoneQ = url.searchParams.get('zone') || '';
      let zid = '';
      if (zoneQ) {
        const zs = await cfZones();
        const hit = zs.find((z) => z.id === zoneQ || z.name === zoneQ.toLowerCase());
        if (hit) zid = hit.id;
      }
      if (!zid && name) { try { zid = await zoneIdForHost(name); } catch { zid = ''; } }
      if (!zid) zid = String(cf.zoneId || '');
      if (!zid) throw new Error('还没填 Zone ID（设置卡里点「验证 token」可以自动带出来）');
      const q = `/zones/${zid}/dns_records?per_page=100` + (name ? `&name=${encodeURIComponent(name)}` : '');
      const list = await cfApi(q);
      return sendJson(res, 200, { ok: true, zoneId: zid, records: (list || []).map((r) => ({ id: r.id, type: r.type, name: r.name, content: r.content, proxied: r.proxied, ttl: r.ttl })) });
    } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
  }
  if (p === '/api/cf/dns' && req.method === 'POST') {
    try {
      const cf = state.settings.cf || {};
      const body = await readBody(req);
      const type = String(body.type || 'CNAME').toUpperCase();
      const name = String(body.name || '').trim();
      const content = String(body.content || '').trim();
      if (!/^[A-Z]{1,6}$/.test(type)) throw new Error('记录类型不合法');
      if (!name) throw new Error('要填主机名（例如 panel.example.com）');
      if (!content) throw new Error('要填目标（隧道就是 <隧道ID>.cfargotunnel.com）');
      let zid = String(body.zoneId || '');
      if (!zid && body.zone) {
        const zs = await cfZones();
        const hit = zs.find((z) => z.name === String(body.zone).toLowerCase() || z.id === String(body.zone));
        if (hit) zid = hit.id;
      }
      if (!zid) zid = await zoneIdForHost(name);
      if (!zid) throw new Error('还没填 Zone ID');
      const rec = await cfApi(`/zones/${zid}/dns_records`, {
        method: 'POST',
        body: { type, name, content, proxied: body.proxied !== false, comment: 'created by cf-tunnel-panel' },
      });
      log(`已创建 DNS 记录 ${type} ${name} → ${content}`, 'panel');
      return sendJson(res, 200, { ok: true, zoneId: zid, record: { id: rec.id, type: rec.type, name: rec.name, content: rec.content } });
    } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
  }
  {
    const md = p.match(/^\/api\/cf\/dns\/([\w-]+)\/delete$/);
    if (md && req.method === 'POST') {
      try {
        const cf = state.settings.cf || {};
        const zq = url.searchParams.get('zone') || '';
        let zid = '';
        if (zq) {
          const zs = await cfZones();
          const hit = zs.find((z) => z.id === zq || z.name === zq.toLowerCase());
          if (hit) zid = hit.id;
        }
        if (!zid) zid = String(cf.zoneId || '');
        if (!zid) throw new Error('还没填 Zone ID');
        await cfApi(`/zones/${zid}/dns_records/${md[1]}`, { method: 'DELETE' });
        log(`已删除 DNS 记录 ${md[1]}`, 'panel');
        return sendJson(res, 200, { ok: true });
      } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
    }
  }

  if (cdm && req.method === 'POST') {
    try {
      const cf = state.settings.cf || {};
      if (!cf.accountId) throw new Error('还没填 Account ID');
      await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${cdm[1]}`, { method: 'DELETE' });
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  return false;
}

/**
 * 预热边缘缓存：把当前代码指纹下的静态资源在 Cloudflare 边缘各抓一遍。
 * 路由 /api/cf/cache/warm 和「接管成 leader 后自愈」共用这一段，免得两处各写一套判定。
 * host 优先级：显式传入 > 浏览器实际在访问的域名（Cloudflare 会带 X-Forwarded-Host）
 *            > 本机 Host 头 > 最后才回落到配置里的命名隧道。
 * 以前是「挑第一条带域名的命名隧道」，多隧道部署会去预热别人的域名
 * （demo.jianghugs.shop 指向 192.168.0.60:8788，那里的 /login 是 404 —— 一个都没预热到，
 *  却照样把状态记成「已预热」，横幅还自己消失了）。
 */
/** 预热证书短缓存：leader 启动后调一次，省掉第一波访客打开监控页的等待 */
async function warmCerts() {
  const cf = state.settings.cf || {};
  if (!cf.zoneId) return null;
  try {
    const certs = await certwatch.collectCerts();
    _certsMemo = { at: Date.now(), zoneId: cf.zoneId, data: certs };
    return certs;
  } catch (e) {
    return null;
  }
}

async function warmCache({ host: hostIn, paths: pathsIn, fwdHost, rawHost } = {}) {
  const fh = String(fwdHost || '').split(',')[0].trim();
  const rh = String(rawHost || '').trim();
  const named = publicTunnels().find((t) => t.mode === 'named' && t.publicHostname);
  const host = String(hostIn || fh || rh || (named && named.publicHostname) || '').trim();
  if (!host) throw new Error('没有可用的公网域名：在请求里带 host，或先在「隧道出口」里配一条命名隧道');
  const base = /^https?:\/\//i.test(host) ? host.replace(/\/+$/, '') : `https://${host}`;
  // 回环地址（API 测试、本机 curl 直连实例时就是这种）不是「公网域名」，不能当成预热过的入口记下来：
  // 否则下次发版自愈会照着 https://127.0.0.1:8095 去抓，而面板本身不是 https，18 条全失败。
  const loopbackHost = (() => {
    try { return /^(127\.0\.0\.1|localhost|\[::1\]|::1)$/i.test(new URL(base).hostname); } catch { return false; }
  })();
  const v = (() => { try { return (ident.buildInfo().code || 'dev').slice(0, 8); } catch { return 'dev'; } })();
  const paths = (Array.isArray(pathsIn) && pathsIn.length ? pathsIn.map(String) : web.warmPaths(v))
    .slice(0, 40)
    .map((x) => (x.startsWith('/') ? x : '/' + x));
  const out = [];
  for (const path0 of paths) {
    const t0 = Date.now();
    try {
      const r = await fetch(base + path0, { method: 'GET', headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(10000) });
      await r.arrayBuffer();
      out.push({
        path: path0, status: r.status, ms: Date.now() - t0,
        cache: r.headers.get('cf-cache-status') || '', age: r.headers.get('age') || '',
        colo: (() => { const c = r.headers.get('cf-ray') || ''; const m = /-([A-Z]{3})$/i.exec(c); return m ? m[1].toUpperCase() : ''; })(),
      });
    } catch (e) {
      const coloOf = (c) => { const mm = /-([A-Z]{3})$/i.exec(String(c || '')); return mm ? mm[1].toUpperCase() : ''; };
      try {
        // IPv4 兜底，别让「本机没 v6 出口」被误判成缓存不通
        const v4 = await getV4(base + path0, { timeout: 10000, headers: { 'Cache-Control': 'no-cache' } });
        out.push({
          path: path0, status: v4.status, ms: Date.now() - t0,
          cache: v4.headers['cf-cache-status'] || '', age: v4.headers['age'] || '',
          colo: coloOf(v4.headers['cf-ray']),
        });
      } catch (e2) {
        out.push({ path: path0, status: 0, ms: Date.now() - t0, error: e.message });
      }
    }
  }
  // 只有 2xx/3xx 才算真预热成功。以前把「请求了几个」当成功数，404 也记成已预热，
  // 横幅于是在什么都没做成的情况下自己消失 —— 比不显示更糟。
  const good = out.filter((x) => x.status >= 200 && x.status < 400);
  const bad = out.filter((x) => !(x.status >= 200 && x.status < 400));
  const hit = out.filter((x) => x.cache === 'HIT').length;
  if (loopbackHost) {
    // 回环预热（API 回归、本机 curl 直连实例）测的根本不是公网入口，结果必然全是 0/ERR。
    // 2026-12-03 踩过：这些结果被写进 code/ok/badCount 之后，概览页冒红条「18 个全都没成功」，
    // 而 leader 自愈预热看到 code === ASSET_V 又认为不必预热 → 红条永久挂着，只能人手工点一次。
    // 所以回环预热只留一个时间戳痕迹，判据字段一个都不动。
    state.warm = Object.assign({}, state.warm || {}, { loopbackAt: Date.now() });
    saveState('cache-warm');
    return { base, v, out, good, bad, hit, loopback: true };
  }
  state.warm = {
    code: v, at: Date.now(),
    host: base,
    paths: out.length, ok: good.length, hit,
    badCount: bad.length,
    bad: bad.slice(0, 6).map((x) => ({ path: x.path, status: x.status || 0 })),
  };
  saveState('cache-warm');
  return { base, v, out, good, bad, hit };
}

module.exports = { handle, warmCache, warmCerts };
