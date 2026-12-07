'use strict';
/**
 * tunnels 相关路由（C8 拆分自 src/server.js，块内逻辑逐行未改）。
 * 公共依赖统一在 ./_deps.js（十份样板合并后的唯一一份）。
 */
const {
  readBody,
  sendJson,
  newTunnel,
  saveState,
  state,
  firstTunnel,
  runtimes,
  tunnelById,
  tunnelRt,
  applyTunnelFields,
  publicTunnels,
  runtimeOf,
  startAll,
  startTunnel,
  stopAll,
  stopTunnel,
} = require('./_deps');

// 这条隧道是不是承载「当前这次请求」进来的那条？
// 是的话，重启/停止它会把正在等响应的这个连接一起掐断 —— 浏览器只会看到 502，
// 而实际操作是成功的（2026-12-07 用户在 panel隧道 上点「保存并重启」遇到的形态）。
// 处理办法：先把响应发出去，再延迟动手，并告诉前端「这是你自己那条」，让页面等着重连。
function hostOf(req) {
  const raw = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim().toLowerCase();
  return raw.replace(/:\d+$/, '');
}
function isSelfEntry(req, t) {
  if (!t) return false;
  const host = hostOf(req);
  if (!host) return false;
  // 本机 / 局域网直连不走隧道，重启它不会断这个连接
  if (/^(127\.0\.0\.1|localhost|::1|\[::1\])$/.test(host)) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  const norm = (x) => String(x || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
  const rt = tunnelRt(t.id) || {};
  const urls = [rt.publicUrl, rt.url].map((u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } });
  const list = [t.publicHostname, ...(Array.isArray(t.extraHostnames) ? t.extraHostnames : []), ...urls]
    .map(norm).filter(Boolean);
  return list.includes(host);
}

async function handle(p, req, res, url) {
  // ---- 多隧道出口 CRUD
  if (p === '/api/tunnels' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, tunnels: publicTunnels().map((t) => ({ ...t, ...runtimeOf(t.id) })) });
  }
  if (p === '/api/tunnels' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      if (state.tunnels.length >= 8) throw new Error('最多 8 个隧道出口，够用了吧');
      const t = applyTunnelFields(newTunnel(), body);
      state.tunnels.push(t);
      saveState('tunnel-add');
      if (t.enabled) startTunnel(t.id);
      return sendJson(res, 200, { ok: true, id: t.id, tunnels: publicTunnels().map((x) => ({ ...x, ...runtimeOf(x.id) })) });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (p === '/api/tunnels/start-all' && req.method === 'POST') { startAll(); return sendJson(res, 200, { ok: true }); }
  if (p === '/api/tunnels/stop-all' && req.method === 'POST') { stopAll(); return sendJson(res, 200, { ok: true }); }

  const tm = p.match(/^\/api\/tunnels\/([\w-]+)(?:\/(start|stop|restart|delete))?$/);
  if (tm && req.method === 'POST') {
    const t = tunnelById(tm[1]);
    if (!t) return sendJson(res, 404, { ok: false, error: '这个隧道出口不存在（可能已被删除）' });
    const action = tm[2];
    if (action === 'delete') {
      stopTunnel(t.id, true);
      state.tunnels = state.tunnels.filter((x) => x.id !== t.id);
      if (!state.tunnels.length) state.tunnels = [newTunnel({ id: 'main', name: '主隧道出口' })];
      runtimes.delete(t.id);
      saveState('tunnel-del');
      return sendJson(res, 200, { ok: true, tunnels: publicTunnels() });
    }
    const selfEntry = isSelfEntry(req, t);
    if (action === 'start' || action === 'restart') {
      if (selfEntry) {
        sendJson(res, 200, { ok: true, status: 'starting', restarting: true, selfRestart: true });
        setTimeout(() => startTunnel(t.id), 400);
        return;
      }
      startTunnel(t.id);
      return sendJson(res, 200, { ok: true, status: tunnelRt(t.id).status, restarting: true });
    }
    if (action === 'stop') {
      if (selfEntry) {
        // 停掉自己的入口 = 这个地址从此打不开，必须让前端明确警告，别让用户一脸问号
        sendJson(res, 200, { ok: true, status: 'stopping', selfRestart: true, selfStop: true });
        setTimeout(() => stopTunnel(t.id), 400);
        return;
      }
      stopTunnel(t.id);
      return sendJson(res, 200, { ok: true, status: tunnelRt(t.id).status });
    }
    try {
      const body = await readBody(req);
      applyTunnelFields(t, body);
      saveState('tunnel');
      if (isSelfEntry(req, t)) {
        // 先回包再重启：这个连接就是本隧道带进来的，同步重启会让响应发不出去
        sendJson(res, 200, { ok: true, id: t.id, status: 'starting', restarting: true, selfRestart: true, tunnels: publicTunnels() });
        setTimeout(() => startTunnel(t.id), 400);
        return;
      }
      startTunnel(t.id);
      return sendJson(res, 200, { ok: true, id: t.id, status: tunnelRt(t.id).status, restarting: true, tunnels: publicTunnels() });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // 旧接口（单隧道时代）保留，作用于第一个出口，方便老脚本/书签继续用
  if (p === '/api/tunnel' && req.method === 'POST') {
    const t0 = firstTunnel();
    const body = await readBody(req);
    applyTunnelFields(t0, body);
    saveState('tunnel');
    if (isSelfEntry(req, t0)) {
      sendJson(res, 200, { ok: true, selfRestart: true, tunnel: { status: 'starting', mode: t0.mode } });
      setTimeout(() => startTunnel(t0.id), 400);
      return;
    }
    startTunnel(t0.id);
    return sendJson(res, 200, { ok: true, tunnel: { status: tunnelRt(t0.id).status, mode: t0.mode } });
  }
  if (p === '/api/tunnel/start' && req.method === 'POST') { startAll(); return sendJson(res, 200, { ok: true }); }
  if (p === '/api/tunnel/stop' && req.method === 'POST') { stopAll(); return sendJson(res, 200, { ok: true }); }
  return false;
}

module.exports = { handle };
