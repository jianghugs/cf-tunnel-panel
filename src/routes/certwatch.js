'use strict';
/**
 * 证书与域名到期相关路由（v0.29.87，C8 之后的新组，风格同 src/routes/*.js）
 *
 *   GET  /api/certwatch        上次检查的结果（只读缓存，不发网络请求——监控页与体检都走这个）
 *   POST /api/certwatch/check  立刻查一次边缘证书（手动按钮用；只落盘不发通知，免得点一下就推一条）
 *   GET  /api/domains          手填的域名到期表
 *   POST /api/domains          保存手填表
 *   POST /api/domains/probe    试自动查某个域名的注册到期日（Cloudflare registrar → 公开 RDAP）
 *
 * 写接口的权限由 src/core/perm.js 的 POINT_PATHS 统一拦（/api/domains → settings，
 * /api/certwatch → tools），这里不再各写一遍 role 判断。
 */

const { sendJson, readBody, saveState, stateProxy, authOf, clientIpOf, auditRecord } = require('./_deps');
const certwatch = require('../core/certwatch');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function audits(req, action, target) {
  try {
    auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: req.method, path: req.url, status: 200, action, target });
  } catch (e) {}
}

async function bodyOf(req) {
  let body = {};
  try {
    body = await readBody(req);
    if (typeof body === 'string') body = JSON.parse(body || '{}');
  } catch (e) {
    throw new Error('请求体读不出来（要 JSON）');
  }
  return body && typeof body === 'object' ? body : {};
}

/** 手填表的清洗：域名必填、日期要么空要么 YYYY-MM-DD，其余字段一律不认 */
function cleanDomains(input) {
  const list = Array.isArray(input) ? input : [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const host = String((raw && raw.host) || '').trim().toLowerCase();
    if (!host) continue;
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) throw new Error(`域名写得不对：${host}`);
    if (seen.has(host)) continue;
    seen.add(host);
    const expiresOn = String((raw && raw.expiresOn) || '').trim();
    if (expiresOn && !DATE_RE.test(expiresOn)) throw new Error(`${host} 的到期日要写成 2027-02-01`);
    out.push({ host, expiresOn });
  }
  return out;
}

async function handle(p, req, res) {
  if (p === '/api/certwatch' && req.method === 'GET') {
    const snap = certwatch.snapshot();
    return sendJson(res, 200, { ok: true, ...snap }), true;
  }

  if (p === '/api/certwatch/check' && req.method === 'POST') {
    try {
      const snap = await certwatch.check({ notify: false });
      audits(req, '检查证书到期', `${snap.certs.length} 张证书`);
      return sendJson(res, 200, { ok: true, ...snap }), true;
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: e.message, ...certwatch.snapshot() }), true;
    }
  }

  if (p === '/api/domains' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, domains: certwatch.domains() }), true;
  }

  if (p === '/api/domains' && req.method === 'POST') {
    let body;
    try { body = await bodyOf(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }), true; }
    let list;
    try { list = cleanDomains(body.domains); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }), true; }
    const s = stateProxy;
    if (!s.settings) s.settings = {};
    s.settings.domains = list;
    saveState();
    audits(req, '保存域名到期表', `${list.length} 个域名`);
    return sendJson(res, 200, { ok: true, domains: certwatch.domains() }), true;
  }

  if (p === '/api/domains/probe' && req.method === 'POST') {
    let body;
    try { body = await bodyOf(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }), true; }
    const host = String(body.host || '').trim().toLowerCase();
    if (!host) return sendJson(res, 400, { ok: false, error: '先填域名' }), true;
    const r = await certwatch.probeDomain(host);
    return sendJson(res, 200, r), true;
  }

  return false;
}

module.exports = { handle, cleanDomains };
