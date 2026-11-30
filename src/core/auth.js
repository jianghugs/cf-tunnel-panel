'use strict';
/**
 * 面板鉴权（Basic / 只读账号 / 防爆破）
 * 从 src/server.js 按职责拆出（v0.9.0），仅做搬运，行为不变。
 */

const path=require('path');
 const bcrypt=require('bcryptjs');

const { log } = require('./util');
const session = require('./session');
const totp = require('./totp');
const secret = require('./secret');
const crypto = require('crypto');
const audit = require('./audit');
const { notify } = require('./notify');
const tokens = require('./tokens');
const _state = require('./state');
const state = _state.stateProxy;
const users = require('./users');

/**
 * 按用户名解析「当前」角色与权限：
 *   内置管理员（state.panel.user）→ admin；用户表里的记录 → 它的角色/权限项；
 *   都找不到但有旧会话角色 → 用旧角色兜一次（升级前签发的会话不至于立刻失效）。
 * 返回 null 表示这个账号已经不存在或已被停用。
 */
function roleInfo(name, fallbackRole) {
  const u = String(name || '').trim();
  const root = String((state.panel && state.panel.user) || '');
  if (u && root && u === root) return { role: 'admin', perms: users.POINT_KEYS.slice(), uid: 'root' };
  const ent = users.find(u);
  if (ent) {
    if (ent.enabled === false) return null;
    return { role: ent.role, perms: users.effective(ent), uid: ent.id };
  }
  if (fallbackRole) {
    return { role: fallbackRole, perms: fallbackRole === 'admin' ? users.POINT_KEYS.slice() : (users.ROLE_POINTS[fallbackRole] || []), uid: '' };
  }
  return null;
}

function authOk(req) {
  return checkAuth(req).ok;
}

/** 面板登录：区分「没带凭证」和「带错了」，后者要计失败次数（防暴力破解）。
 *  认证优先级：① 会话 cookie（浏览器正常登录）→ ② Basic（curl / 脚本 / Prometheus）。 */
function checkAuth(req) {
  const { user, pass } = state.panel || {};
  if (!user) return { ok: true, tried: false, readonly: false, who: '(未设口令)', via: 'none' };
  // ③ API 令牌（Authorization: Bearer cfp_…）：给脚本/CI 用，不产生会话、不占登录节流
  const authz = String(req.headers.authorization || '');
  if (/^bearer\s+cfp_/i.test(authz)) {
    const raw = authz.replace(/^bearer\s+/i, '').trim();
    const tk = tokens.verify(raw);
    if (!tk) return { ok: false, tried: true, readonly: false, who: '(令牌无效或已吊销)', via: 'token' };
    tokens.touch(tk.id);
    return {
      ok: true, tried: true, readonly: false,
      role: tk.role || 'custom', perms: tk.perms || [],
      who: 'token:' + tk.name, via: 'token', sid: null, session: null,
    };
  }
  const sess = session.fromReq(req);
  if (sess) {
    session.touch(sess.rawId || sess.id);
    // 同一个会话突然换 IP：cookie 被复制到别处、或者手机切了网络。
    // 不拦（拦了正常用户换 Wi-Fi 就进不来），但记审计 + 推一条通知，让你知道有人手里有你的 cookie。
    const ipNow = clientIpOf(req);
    if (ipNow && sess.ip && sess.ip !== ipNow && ipNow !== 'unknown') {
      const prev = sess.ip;
      sess.ip = ipNow;
      sess.prevIp = prev;
      sess.ipChangedAt = Date.now();
      audit.record({ actor: `${sess.user}（会话）`, ip: ipNow, method: req.method, path: String(req.url || ''), status: 200, action: '会话来源 IP 变更', target: `${prev} → ${ipNow}` });
      log(`会话 ${String(sess.rawId || sess.key || '').slice(0, 8)} 的来源 IP 变化：${prev} → ${ipNow}`, 'panel');
      notify('sessionIp', '面板会话换了 IP', `账号：${sess.user}\n原 IP：${prev}\n新 IP：${ipNow}\n时间：${new Date().toLocaleString('zh-CN')}\n\n如果不是你本人切换网络，说明这个 cookie 被复制走了，去「设置 → 登录会话」把它踢掉。`).catch(() => {});
    }
    // 角色/权限每次请求都按「当前用户记录」重算：降权、停用、删号立刻在下一个请求生效。
    const info = roleInfo(sess.user, sess.role);
    if (!info) {
      // 账号被删/被停用：这个会话当场作废，别让它继续挂着。
      try { session.revoke(sess.rawId || sess.id || sess.key); } catch (e) { /* 已经过期就算了 */ }
      return { ok: false, tried: false, readonly: false, role: null, who: `${sess.user}（账号已停用）`, via: 'session' };
    }
    const role = info.role;
    const perms = info.perms || [];
    const ro = role === 'viewer' || perms.length === 0;
    const roleTag = role === 'viewer' ? '只读·会话' : role === 'operator' ? '运维·会话' : role === 'custom' ? '自定义·会话' : '会话';
    return { ok: true, tried: false, readonly: ro, role, perms, uid: info.uid, who: `${sess.user}（${roleTag}）`, via: 'session', sid: sess.rawId || sess.id || sess.key, session: sess };
  }
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return { ok: false, tried: false, readonly: false, who: '(未登录)', via: 'none' };
  const [u, p] = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':');
  if (u === user && verifyBasicCached(u, p, pass)) {
    return { ok: true, tried: true, readonly: false, role: 'admin', perms: users.POINT_KEYS.slice(), uid: 'root', who: u, via: 'basic' };
  }
  const ent = users.find(u);
  if (ent && ent.enabled !== false && ent.pass && verifyBasicCached(u, p, ent.pass)) {
    const perms = users.effective(ent);
    const label = users.ROLE_LABEL[ent.role] || ent.role;
    return { ok: true, tried: true, readonly: perms.length === 0, role: ent.role, perms, uid: ent.id, who: `${u}（${label}）`, via: 'basic' };
  }
  return { ok: false, tried: true, readonly: false, role: null, who: `${u || '(空)'}（口令错误）`, via: 'basic' };
}

/**
 * 登录第一段：账号 + 口令。
 * - 口令错 → 返回 null
 * - 开了 TOTP → 不发会话，返回 { needTotp:true, challenge }，前端再要一次验证码
 * - 没开 → 直接建会话
 */
const CH_KEY = crypto.randomBytes(32);
const CH_TTL = 5 * 60 * 1000;

function issueChallenge(user, role) {
  const payload = Buffer.from(JSON.stringify({ u: user, r: role, e: Date.now() + CH_TTL, n: crypto.randomBytes(6).toString('hex') })).toString('base64url');
  const sig = crypto.createHmac('sha256', CH_KEY).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function readChallenge(token) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig) return null;
  const want = crypto.createHmac('sha256', CH_KEY).update(payload).digest('base64url');
  if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  try {
    const o = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!o || !o.u || !o.r || !(o.e > Date.now())) return null;
    return o;
  } catch { return null; }
}

function knownIps() {
  const set = new Set();
  try {
    for (const s of session.list()) {
      if (s && s.ip) set.add(s.ip);
      if (s && s.prevIp) set.add(s.prevIp);
    }
  } catch (e) { /* 会话表读不到时不阻断登录 */ }
  return set;
}

function maybeNotifyNewIp(known, ip, user, role) {
  if (!ip || !known || known.has(ip)) return;
  const ev = state.notify && state.notify.events;
  if (ev && ev.loginNewIp === false) return;
  notify('loginNewIp', '新设备登录面板', `账号：${user}（${role}）\nIP：${ip}\n时间：${new Date().toLocaleString('zh-CN')}\n\n如果不是你本人登录，去「设置 → 登录会话」把它踢掉。`).catch(() => {});
}

function login({ user, pass, ip = '', ua = '', remember = false }) {
  const admin = state.panel || {};
  const u = String(user || '');
  const p = String(pass || '');
  let role = '';
  if (admin.user && u === admin.user && secret.verify(admin.pass, p)) role = 'admin';
  else {
    const ent = users.find(u);
    if (ent && ent.enabled !== false && ent.pass && secret.verify(ent.pass, p)) role = ent.role;
  }
  if (!role) return null;
  if (state.totp && state.totp.enabled && state.totp.secret) {
    return { needTotp: true, role, user: u, challenge: issueChallenge(u, role) };
  }
  const known = knownIps();
  const s = session.create({ user: u, role, ip, ua, remember: !!remember });
  users.touchLogin(u);
  maybeNotifyNewIp(known, ip, u, role);
  return s;
}

/**
 * 登录第二段：验证码（或恢复码）→ 建会话。
 * 恢复码用掉即删（一次性），磁盘上只存 sha256。
 */
function completeTotp({ challenge, code, ip = '', ua = '', remember = false }) {
  const ch = readChallenge(challenge);
  if (!ch) return { ok: false, error: '验证已过期，请重新登录' };
  const conf = state.totp || {};
  const raw = String(code || '').trim();
  let passed = false;
  let usedRecovery = false;
  if (/^\d{6}$/.test(raw.replace(/\s/g, ''))) {
    passed = totp.verify(conf.secret, raw) !== null;
  } else if (raw) {
    const h = totp.hashRecovery(raw);
    const arr = Array.isArray(conf.recovery) ? conf.recovery : [];
    const i = arr.indexOf(h);
    if (i >= 0) { arr.splice(i, 1); conf.recovery = arr; passed = true; usedRecovery = true; }
  }
  if (!passed) return { ok: false, error: '验证码不对（注意手机时间要和服务器一致）' };
  const known = knownIps();
  const s = session.create({ user: ch.u, role: ch.r, ip, ua, remember: !!remember });
  maybeNotifyNewIp(known, ip, ch.u, ch.r);
  return { ok: true, session: s, usedRecovery };
}

// Basic 认证每次请求都要跑一次 bcrypt（本机 aarch64 上 10 轮约 170ms），
// 会把页面加载拖慢一个数量级。这里缓存「已验证通过的 (用户,口令,哈希)」10 分钟：
// 只对成功结果缓存（错口令照常走 bcrypt + 失败计数），改口令时整表清空。
const basicPassCache = new Map(); // key -> expiresAt
const BASIC_CACHE_MS = 10 * 60 * 1000;

function basicCacheKey(u, p, stored) {
  return crypto.createHash('sha256').update(`${u}\u0000${p}\u0000${stored}`).digest('hex');
}

/** 校验 Basic 口令：先查缓存，未命中才跑 bcrypt 并把成功结果记下来。 */
function verifyBasicCached(u, p, stored) {
  if (!stored) return false;
  const key = basicCacheKey(u, p, String(stored));
  const exp = basicPassCache.get(key);
  if (exp && exp > Date.now()) return true;
  const okNow = secret.verify(stored, p);
  if (okNow) {
    if (basicPassCache.size > 200) basicPassCache.clear();
    basicPassCache.set(key, Date.now() + BASIC_CACHE_MS);
  }
  return okNow;
}

/** 口令变更后调用：旧口令的缓存必须立刻失效。 */
function clearBasicCache() {
  basicPassCache.clear();
}

// 登录失败计数：同一 IP 10 分钟内错 8 次，锁 10 分钟。
// 面板一旦挂到公网（隧道 / 反代），Basic 认证没有内置锁，等于可以无限猜。
const authFails = new Map(); // ip -> { count, firstAt, until }
const AUTH_FAIL_LIMIT = 8;
const AUTH_FAIL_WINDOW = 10 * 60 * 1000;
const AUTH_BLOCK_MS = 10 * 60 * 1000;

/** 取真实客户端 IP：优先 X-Forwarded-For 首段（经 Caddy/Cloudflare 转发时），否则用 socket 地址。 */
function clientIpOf(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (xf) return xf;
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function authBlockedFor(req) {
  const ip = clientIpOf(req);
  const st = authFails.get(ip);
  if (st && st.until > Date.now()) return Math.ceil((st.until - Date.now()) / 1000);
  return 0;
}

function noteAuthFail(req) {
  const ip = clientIpOf(req);
  const now = Date.now();
  const st = authFails.get(ip) || { count: 0, firstAt: now, until: 0 };
  if (now - st.firstAt > AUTH_FAIL_WINDOW) { st.count = 0; st.firstAt = now; }
  st.count += 1;
  if (st.count >= AUTH_FAIL_LIMIT && st.until < now) {
    st.until = now + AUTH_BLOCK_MS;
    log(`面板登录连续失败 ${st.count} 次（${ip}），已锁定 ${AUTH_BLOCK_MS / 60000} 分钟`, 'panel');
  }
  authFails.set(ip, st);
}

function clearAuthFail(req) { authFails.delete(clientIpOf(req)); }

/** 校验并归一化前端提交的路由数组。plaintext 口令在这里转成 bcrypt 哈希。 */

module.exports = {
  login, completeTotp, checkAuth, authOk, clearAuthFail, noteAuthFail, authBlockedFor, clientIpOf, clearBasicCache, authFails, AUTH_FAIL_LIMIT, AUTH_FAIL_WINDOW, AUTH_BLOCK_MS
};
