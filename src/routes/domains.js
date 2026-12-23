'use strict';
/**
 * 「一键加域名」：给家里某个服务开一个公网子域名，一次做完四件事 ——
 *   ① Cloudflare DNS 建 CNAME（指向隧道的 cfargotunnel.com）
 *   ② 隧道 ingress 加一条 hostname（插在 catch-all 之前）
 *   ③ 面板加一条代理规则（host=该域名、path=/）
 *   ④ 推 Caddy
 *
 * 顺序固定 DNS → ingress → 规则：先建 DNS，任一步失败就停，不留半截配置。
 * 三步都做幂等判断：域名已存在且指向本隧道就直接复用，不报错。
 *
 * 2026-12-07 实测权限：本 Token 有 DNS 写（建/删均 200）与 ingress 写（读-写-回读一致）。
 */
const {
  state, saveState, pushCaddy, readBody, sendJson, auditRecord, log, authOf, clientIpOf,
  validateRoutes, guard, cfApi, PORT, publicRoute, rid,
} = require('./_deps');
const { cfZones, zoneOfHost, zoneIdForHost } = require('../core/integrations');

const SUB_RE = /^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$/;
const UPSTREAM_RE = /^(https?:\/\/|ssh:\/\/|tcp:\/\/)[^\s]{1,300}$/i;

async function listDns(hostname, zid) {
  const cf = state.settings.cf || {};
  const zoneId = zid || cf.zoneId;
  const list = await cfApi(`/zones/${zoneId}/dns_records?name=${encodeURIComponent(hostname)}`).catch(() => null);
  return Array.isArray(list) ? list : [];
}

async function readIngress(tid) {
  const cf = state.settings.cf || {};
  const cur = await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tid}/configurations`);
  const cfg = Object.assign({}, (cur && cur.config) || {});
  const ing = Array.isArray(cfg.ingress) && cfg.ingress.length ? cfg.ingress.slice() : [{ service: 'http_status:404' }];
  return { cfg, ing };
}

async function putIngress(tid, cfg, ing) {
  const cf = state.settings.cf || {};
  cfg.ingress = ing;
  await cfApi(`/accounts/${cf.accountId}/cfd_tunnel/${tid}/configurations`, { method: 'PUT', body: { config: cfg } });
}

async function handle(p, req, res, url) {
  // 前端弹窗要显示「.jianghugs.shop」后缀
  if (p === '/api/domains/zone' && req.method === 'GET') {
    try {
      const cf = state.settings.cf || {};
      const zs = await cfZones();
      const primary = zs.find((z) => z.id === cf.zoneId) || zs[0] || null;
      return sendJson(res, 200, {
        ok: true,
        zone: primary ? primary.name : '',
        zoneId: primary ? primary.id : '',
        zones: zs.map((z) => ({ id: z.id, name: z.name })),
      });
    } catch (e) {
      return sendJson(res, 200, { ok: true, zone: '', zoneId: '', zones: [], error: e.message });
    }
  }

  // ── 一键加域名 ────────────────────────────────────────────────
  if (p === '/api/domains/quick' && req.method === 'POST') {
    const created = { dns: null, ingress: null, route: null };
    let stage = null;   // 参数校验阶段不标阶段，避免「明明没碰 Cloudflare 却报 stage:dns」
    let zidForRollback = '';
    try {
      const body = await readBody(req);
      const cf = state.settings.cf || {};
      if (!cf.accountId || !cf.token) throw new Error('还没配好 Cloudflare（设置 → Cloudflare API）');

      const zs = await cfZones();
      const wantZone = String(body.zone || '').trim().toLowerCase();
      const zsel = wantZone ? zs.find((z) => z.name === wantZone || z.id === wantZone) : null;
      if (wantZone && !zsel) throw new Error('没有这个域名：' + wantZone);
      let hostname = String(body.hostname || '').trim().toLowerCase();
      const sub = String(body.sub || '').trim().toLowerCase();
      if (!hostname) {
        if (!SUB_RE.test(sub)) throw new Error('子域名只能用小写字母、数字和减号（如 dsm、my-app），最多 42 位');
        const zn = zsel ? zsel.name : ((zs.find((z) => z.id === cf.zoneId) || zs[0] || {}).name || '');
        if (!zn) throw new Error('还没填 Zone ID（设置 → Cloudflare API）');
        hostname = sub + '.' + zn;
      }
      if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(hostname)) throw new Error('域名格式不对：' + hostname);
      const zhit = zoneOfHost(zs, hostname);
      if (!zhit) throw new Error('这个域名不在 token 能看到的 zone 里：' + (zs.map((z) => z.name).filter(Boolean).join(' / ') || '无'));
      const zone = zhit.name;
      const zoneId = zhit.id;
      zidForRollback = zoneId;

      const upstream = String(body.upstream || '').trim().replace(/\/+$/, '');
      if (!UPSTREAM_RE.test(upstream)) throw new Error('上游要写成 http://192.168.1.10:8080 这样带协议的完整地址');

      // 前端传的是面板自己的隧道 id（8 位）；真正喂给 Cloudflare 的是 token 里的 36 位 UUID
      const wantId = String(body.tunnelId || '').trim();
      const tun = (state.tunnels || []).find((t) => String(t.id) === wantId);
      if (!tun) throw new Error('请选一个隧道出口（没有这个隧道）');
      const tid = String(tun.tokenTunnelId || '');
      if (!/^[0-9a-fA-F-]{36}$/.test(tid)) throw new Error('这个隧道还没有 Cloudflare 侧的隧道 ID（先启动一次让它连上，再回来重试）');

      if (state.routes.some((r) => String(r.host || '').toLowerCase() === hostname)) {
        throw new Error(`代理规则里已经有 ${hostname} 了，先去规则列表改那条`);
      }

      // ① DNS
      const same = await listDns(hostname, zoneId);
      const mine = same.find((r) => r.type === 'CNAME' && new RegExp('^' + tid + '\\.cfargotunnel\\.com$', 'i').test(String(r.content || '')));
      if (mine) {
        created.dns = { id: mine.id, action: 'reuse' };
      } else {
        const other = same.filter((r) => !mine.includes(r));
        if (other.length) {
          throw new Error(`${hostname} 已经有一条 ${other[0].type} 记录指向 ${other[0].content}，先手动处理掉再加`);
        }
        stage = 'dns';
        const rec = await cfApi(`/zones/${zoneId}/dns_records`, {
          method: 'POST',
          body: { type: 'CNAME', name: hostname, content: tid + '.cfargotunnel.com', proxied: true, comment: 'created by cf-tunnel-panel' },
        });
        created.dns = { id: rec && rec.id, action: 'create' };
      }

      // ② ingress
      stage = 'ingress';
      const { cfg, ing } = await readIngress(tid);
      const already = ing.find((x) => String(x.hostname || '').toLowerCase() === hostname);
      if (already) {
        created.ingress = { action: 'reuse', service: already.service };
      } else {
        let tail = ing.filter((x) => !x.hostname);
        if (!tail.length) tail = [{ service: 'http_status:404' }];
        const head = ing.filter((x) => x.hostname);
        await putIngress(tid, cfg, [...head, { hostname, service: 'http://127.0.0.1:8080' }, ...tail]);
        created.ingress = { action: 'create', service: 'http://127.0.0.1:8080' };
      }

      // ③ 规则
      stage = 'rule';
      const one = {
        id: rid(), name: sub || hostname.split('.')[0], enabled: true, host: hostname, path: '/',
        upstream, insecureSkipVerify: !!body.insecureSkipVerify, tunnelId: wantId, strip: true,
      };
      const next = validateRoutes(state.routes.concat(one), state.routes);
      const g = guard.inspect(next, { panelPort: PORT, prevRoutes: state.routes });
      if (g.blocked && !body.force) {
        throw new Error((g.issues[0] && g.issues[0].reason) || '规则校验没通过，确认无误就带 force:true 再来');
      }
      state.routes = next;
      saveState('route-add');
      const caddy = await pushCaddy();
      created.route = one;

      log(`一键加域名：${hostname} → ${upstream}（DNS ${created.dns.action} / ingress ${created.ingress.action}）`, 'panel');
      auditRecord({
        actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200,
        action: '一键加域名', target: `${hostname} → ${upstream}`,
      });
      return sendJson(res, 200, { ok: true, hostname, upstream, created, caddy, route: publicRoute(one) });
    } catch (e) {
      // 只在「DNS 是这一步刚建的」时才回收，避免把用户原有的记录删掉
      let rollback = null;
      if (stage !== 'dns' && created.dns && created.dns.action === 'create') {
        const zid = zidForRollback || (state.settings.cf || {}).zoneId;
        rollback = await cfApi(`/zones/${zid}/dns_records/${created.dns.id}`, { method: 'DELETE' }).catch((x) => ({ error: x.message }));
      }
      return sendJson(res, 400, { ok: false, error: e.message, stage, rollback });
    }
  }

  // ── 一键删域名（三样一起清）────────────────────────────────────
  if (p === '/api/domains/remove' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const routeId = String(body.routeId || '').trim();
      const hostname = String(body.hostname || '').trim().toLowerCase();
      const route = state.routes.find((r) => (routeId && r.id === routeId) || (hostname && String(r.host || '').toLowerCase() === hostname));
      if (!route) throw new Error('找不到这条规则');

      const out = { route: 'delete', dns: null, ingress: null };

      state.routes = state.routes.filter((r) => r !== route);
      saveState('route-del');
      await pushCaddy();

      const host = String(route.host || '').toLowerCase();
      const rTun = (state.tunnels || []).find((t) => String(t.id) === String(route.tunnelId || ''));
      const tid = String((rTun && rTun.tokenTunnelId) || route.tunnelId || '');

      if (host && body.removeIngress !== false && /^[0-9a-fA-F-]{36}$/.test(tid)) {
        const { cfg, ing } = await readIngress(tid);
        const next = ing.filter((x) => String(x.hostname || '').toLowerCase() !== host);
        await putIngress(tid, cfg, next.length ? next : [{ service: 'http_status:404' }]);
        out.ingress = 'delete';
      }

      if (host && body.removeDns !== false) {
        let zid = '';
        try { zid = await zoneIdForHost(host); } catch { zid = ''; }
        if (zid) {
          const same = await listDns(host, zid);
          const cfarg = same.filter((r) => r.type === 'CNAME' && /cfargotunnel\.com$/i.test(String(r.content || '')));
          for (const r of cfarg) {
            await cfApi(`/zones/${zid}/dns_records/${r.id}`, { method: 'DELETE' }).catch(() => null);
          }
          out.dns = cfarg.length ? 'delete' : 'none';
        }
      }

      log(`一键删域名：${host || routeId}（${JSON.stringify(out)}）`, 'panel');
      auditRecord({
        actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200,
        action: '一键删域名', target: host || routeId,
      });
      return sendJson(res, 200, { ok: true, ...out });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  return false;
}

module.exports = { handle };
