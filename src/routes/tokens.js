'use strict';
/**
 * API 令牌路由（只有内置管理员能用）。
 * 权限点映射里刻意不给 /api/tokens 分配权限点：只有 admin 全通，operator 拿到「用户与权限」
 * 也不该能造出一个比自己权限更大的长期凭据。
 */
const {
  auditRecord,
  clientIpOf,
  readBody,
  sendJson,
  saveState,
  authOf,
} = require('./_deps');

const tokens = require('../core/tokens');
const users = require('../core/users');

function isRoot(req) {
  return (authOf(req).role || 'admin') === 'admin';
}

async function handle(p, req, res) {
  if (!p.startsWith('/api/tokens')) return;

  if (p === '/api/tokens' && req.method === 'GET') {
    if (!isRoot(req)) return sendJson(res, 403, { ok: false, error: '只有管理员能查看 API 令牌' });
    return sendJson(res, 200, {
      ok: true,
      items: tokens.list(),
      points: users.POINTS,
      max: 50,
      hint: '令牌只在创建时显示一次明文，之后只留前后几位方便辨认；吊销立即生效。',
    });
  }

  if (p === '/api/tokens' && req.method === 'POST') {
    if (!isRoot(req)) return sendJson(res, 403, { ok: false, error: '只有管理员能创建 API 令牌' });
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: '请求体不合法' });
    }
    try {
      const r = tokens.create({
        name: body.name,
        perms: body.perms,
        days: body.days,
        by: authOf(req).who,
      });
      saveState('token-add');
      auditRecord({
        action: '创建 API 令牌',
        target: `${r.item.name}（${r.item.perms.length} 个权限点）`,
        ip: clientIpOf(req),
        actor: authOf(req).who,
        method: req.method,
        path: p,
        status: 200,
        ms: 0,
      });
      return sendJson(res, 200, { ok: true, token: r.token, item: r.item, hint: '这串明文只显示这一次，复制走之后页面不会再显示。' });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (p === '/api/tokens/delete' && req.method === 'POST') {
    if (!isRoot(req)) return sendJson(res, 403, { ok: false, error: '只有管理员能吊销 API 令牌' });
    const body = await readBody(req);
    const id = String(body.id || '');
    const t = tokens.list().find((x) => x.id === id);
    if (!t) return sendJson(res, 400, { ok: false, error: '这个令牌不存在（可能已经被吊销了）' });
    tokens.remove(id);
    saveState('token-del');
    auditRecord({
      action: '吊销 API 令牌',
      target: t.name,
      ip: clientIpOf(req),
      actor: authOf(req).who,
      method: req.method,
      path: p,
      status: 200,
      ms: 0,
    });
    return sendJson(res, 200, { ok: true, id });
  }

  if (p === '/api/tokens/update' && req.method === 'POST') {
    if (!isRoot(req)) return sendJson(res, 403, { ok: false, error: '只有管理员能修改 API 令牌' });
    const body = await readBody(req);
    const id = String(body.id || '');
    const on = body.enabled !== false;
    if (!tokens.setEnabled(id, on)) return sendJson(res, 400, { ok: false, error: '这个令牌不存在' });
    saveState('token-update');
    auditRecord({
      action: on ? '启用 API 令牌' : '停用 API 令牌',
      target: id,
      ip: clientIpOf(req),
      actor: authOf(req).who,
      method: req.method,
      path: p,
      status: 200,
      ms: 0,
    });
    return sendJson(res, 200, { ok: true, id, enabled: on });
  }
}

module.exports = { handle };
