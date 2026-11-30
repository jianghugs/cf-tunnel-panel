'use strict';
/**
 * 首次配置向导路由。
 *
 * GET  /api/onboard           向导状态（四步各自完成没有 + 现在该不该拦）
 * POST /api/onboard/complete  走完了：写 settings.onboarded={done:true}
 * POST /api/onboard/skip      admin 兜底：明知没配完先跳过（记审计，可以再进向导）
 * POST /api/onboard/reset     重新走一遍（清掉 onboarded）
 *
 * 三个 POST 都只认内置管理员（state.panel 那个账号）：
 * 向导会写 Cloudflare 凭证和 DNS，不该让运维/自定义角色的账号碰。
 * 权限点映射见 src/core/perm.js 的 POINT_PATHS。
 */
const { auditRecord, clientIpOf, log, saveState, state, sendJson, authOf } = require('./_deps');
const onboard = require('../core/onboard');

function isRoot(req) {
  const a = authOf(req) || {};
  return (a.role || 'admin') === 'admin';
}

function denied(res) {
  return sendJson(res, 403, { ok: false, error: '只有内置管理员能完成首次配置', code: 'forbidden' });
}

function mark(req, patch) {
  const prev = (state.settings && state.settings.onboarded) || {};
  const a = authOf(req) || {};
  state.settings.onboarded = Object.assign({}, prev, patch, {
    at: Date.now(),
    by: String(a.who || (state.panel && state.panel.user) || 'admin'),
  });
  saveState('onboard');
  return state.settings.onboarded;
}

async function handle(p, req, res) {
  if (p === '/api/onboard' && req.method === 'GET') {
    const st = onboard.status();
    return sendJson(res, 200, Object.assign({ ok: true }, st));
  }

  if (p === '/api/onboard/complete' && req.method === 'POST') {
    if (!isRoot(req)) return denied(res);
    const st = onboard.status();
    if (!st.configured) {
      const left = st.steps.filter((s) => !s.done && s.key !== 'public').map((s) => s.label);
      return sendJson(res, 400, { ok: false, error: '还没配完：' + left.join('、') });
    }
    const on = mark(req, { done: true, skipped: false });
    auditRecord({ actor: (authOf(req) || {}).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '完成首次配置向导', target: `v${process.env.npm_package_version || ''}`.trim() });
    log('首次配置向导已完成', 'panel');
    return sendJson(res, 200, { ok: true, onboarded: on, status: onboard.status() });
  }

  if (p === '/api/onboard/skip' && req.method === 'POST') {
    if (!isRoot(req)) return denied(res);
    const on = mark(req, { done: false, skipped: true });
    auditRecord({ actor: (authOf(req) || {}).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '跳过首次配置向导', target: 'admin 选择先跳过' });
    log('管理员跳过了首次配置向导（配置未完成）', 'panel');
    return sendJson(res, 200, { ok: true, onboarded: on, status: onboard.status() });
  }

  if (p === '/api/onboard/reset' && req.method === 'POST') {
    if (!isRoot(req)) return denied(res);
    state.settings.onboarded = { done: false, skipped: false, at: Date.now(), by: String((authOf(req) || {}).who || 'admin') };
    saveState('onboard');
    auditRecord({ actor: (authOf(req) || {}).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '重新打开首次配置向导', target: '' });
    return sendJson(res, 200, { ok: true, status: onboard.status() });
  }

  return false;
}

module.exports = { handle };
