'use strict';
/**
 * shares 相关路由（C8 拆分自 src/server.js，块内逻辑逐行未改）。
 * 公共依赖统一在 ./_deps.js（十份样板合并后的唯一一份）。
 */
const {
  path,
  log,
  parseUpstream,
  readBody,
  rid,
  sendJson,
  saveState,
  state,
  caddy,
  pushCaddy,
  shareUrl,
  crypto,
  authOf,
} = require('./_deps');
const QRCode = require('qrcode');
const sharestats = require('../core/sharestats');

async function handle(p, req, res, url) {
  if (p === '/api/shares' && req.method === 'GET') {
    const shares = await Promise.all((state.shares || []).map(async (s) => {
      const u = shareUrl(s.token);
      let qr = null;
      try { qr = await QRCode.toDataURL(u, { width: 220, margin: 1, errorCorrectionLevel: 'M' }); } catch (e) { qr = null; }
      return { ...s, url: u, qr, leftSec: Math.max(0, Math.round((s.expiresAt - Date.now()) / 1000)) };
    }));
    return sendJson(res, 200, { shares });
  }
  if (p === '/api/shares/stats' && req.method === 'GET') {
    const hours = Number((url && url.searchParams.get('hours')) || 24);
    const r = sharestats.collect(hours);
    const who = authOf(req);
    const canDetail = who.role === 'admin' || who.role === 'operator';
    // 访客 IP / UA 明细只给内置管理员与运维；只读账号只拿汇总数字
    if (!canDetail) r.tokens = r.tokens.map((t) => Object.assign({}, t, { recent: [], uaTop: [] }));
    return sendJson(res, 200, Object.assign({ ok: true, detail: canDetail, role: who.role || 'admin' }, r));
  }
  if (p === '/api/shares' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const up = String(body.upstream || '').trim();
      if (!up) throw new Error('上游地址不能为空');
      parseUpstream(up);
      const minutes = Math.max(1, Math.min(10080, Number(body.minutes) || 30));
      const s = {
        id: rid(), token: crypto.randomBytes(9).toString('base64url'),
        name: String(body.name || '临时分享').slice(0, 60), upstream: up,
        createdAt: Date.now(), expiresAt: Date.now() + minutes * 60000,
      };
      state.shares = [...(state.shares || []), s];
      saveState('share-add');
      await pushCaddy();
      log(`已生成分享链接 ${s.name} → ${up}（${minutes} 分钟）`, 'panel');
      // 分享链接 = 一条免登录访问内部服务的凭据。审计由 onreq 统一记，
      // 这里只补 target（哪条分享、指向哪、token 前缀），避免同一动作记两遍（v0.29.148）
      req.__auditTarget = `${s.name} → ${up} · ${minutes} 分钟 · ${s.token.slice(0, 6)}…`;
      let qr = null;
      try { qr = await QRCode.toDataURL(shareUrl(s.token), { width: 220, margin: 1, errorCorrectionLevel: 'M' }); } catch (e) { qr = null; }
      return sendJson(res, 200, { ok: true, share: { ...s, url: shareUrl(s.token), qr }, caddy });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  const sm = p.match(/^\/api\/shares\/([\w-]+)\/delete$/);
  if (sm && req.method === 'POST') {
    const before = (state.shares || []).length;
    const gone = (state.shares || []).find((s) => s.id === sm[1]);
    state.shares = (state.shares || []).filter((s) => s.id !== sm[1]);
    if (state.shares.length === before) return sendJson(res, 404, { ok: false, error: '这条分享链接不存在' });
    saveState('share-del');
    await pushCaddy();
    req.__auditTarget = `${(gone && gone.name) || sm[1]} → ${(gone && gone.upstream) || '?'} · ${(gone && String(gone.token).slice(0, 6)) || ''}…`;
    return sendJson(res, 200, { ok: true, caddy });
  }

  // ---- Cloudflare API
  // ---- 命名隧道的「公共主机名」管理（Cloudflare 隧道配置 API，v0.12 新增）----
  // 以前这一步只能去 Cloudflare 后台点，面板只能提醒"只建 CNAME 会 1033"。
  // 现在直接读写 cf d_tunnel/{id}/configurations：加/删主机名 = 改 ingress 规则。
  return false;
}

module.exports = { handle };
