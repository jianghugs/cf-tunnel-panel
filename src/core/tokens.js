'use strict';
/**
 * API 令牌（脚本 / CI / 外部监控用的长期凭据）。
 *
 * 为什么需要：现在要脚本调面板 API，只能把 admin 口令塞进环境变量或 cron 里，
 * 一旦泄露等于把整个面板交出去，而且换口令会把所有脚本一起弄挂。令牌是独立、可吊销、
 * 可限权的：每个令牌各自勾权限点，走 Authorization: Bearer，不产生会话、不占登录节流额度。
 *
 * 存储：state.tokens[]，只存 sha256，明文只在创建那一刻返回一次（之后只留 hint 前缀方便辨认）。
 */
const crypto = require('crypto');
const { stateProxy: state } = require('./state');
const { rid } = require('./util');
const users = require('./users');

const PREFIX = 'cfp_';
const MAX = 50;
const POINTS = users.POINT_KEYS;

function sha(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function safe(t) {
  return {
    id: t.id,
    name: t.name,
    hint: t.hint,
    perms: t.perms || [],
    role: t.role || 'custom',
    createdAt: t.createdAt || 0,
    lastUsedAt: t.lastUsedAt || 0,
    useCount: t.useCount || 0,
    enabled: t.enabled !== false,
    expiresAt: t.expiresAt || 0,
    by: t.by || '',
  };
}

function list() {
  return (state.tokens || []).filter((t) => t && t.id).map(safe);
}

/** 校验明文令牌：不存在 / 已停用 / 已过期 都返回 null */
function verify(raw) {
  const s = String(raw || '').trim();
  if (!s.startsWith(PREFIX)) return null;
  const h = sha(s);
  const t = (state.tokens || []).find((x) => x && x.hash === h);
  if (!t) return null;
  if (t.enabled === false) return null;
  if (t.expiresAt && Date.now() > t.expiresAt) return null;
  return t;
}

/** 记录使用：同一个令牌 60 秒内只刷一次，避免每个请求都写 state */
const lastTouch = new Map();
function touch(id) {
  const t = (state.tokens || []).find((x) => x && x.id === id);
  if (!t) return;
  const now = Date.now();
  if (now - (lastTouch.get(id) || 0) < 60000) return;
  lastTouch.set(id, now);
  t.lastUsedAt = now;
  t.useCount = (t.useCount || 0) + 1;
}

function create({ name, perms, days, by }) {
  const nm = String(name || '').trim().slice(0, 40);
  if (nm.length < 2) throw new Error('令牌名称至少 2 个字');
  if ((state.tokens || []).length >= MAX) throw new Error(`最多 ${MAX} 个令牌，先吊销不用的`);
  const want = Array.isArray(perms) ? perms : [];
  const picked = want.filter((p) => POINTS.includes(p));
  if (!picked.length) throw new Error('至少要勾一个权限点（否则这个令牌什么都改不了）');
  const raw = PREFIX + crypto.randomBytes(20).toString('hex');
  const d = Math.min(Math.max(Number(days) || 0, 0), 3650);
  const t = {
    id: rid(),
    name: nm,
    hash: sha(raw),
    hint: raw.slice(0, 12) + '…' + raw.slice(-4),
    perms: picked,
    role: 'custom',
    createdAt: Date.now(),
    lastUsedAt: 0,
    useCount: 0,
    enabled: true,
    expiresAt: d ? Date.now() + d * 86400000 : 0,
    by: String(by || ''),
  };
  state.tokens = [...(state.tokens || []), t];
  return { token: raw, item: safe(t) };
}

function remove(id) {
  const before = (state.tokens || []).length;
  state.tokens = (state.tokens || []).filter((t) => t && t.id !== String(id));
  return before !== state.tokens.length;
}

function setEnabled(id, on) {
  const t = (state.tokens || []).find((x) => x && x.id === String(id));
  if (!t) return false;
  t.enabled = !!on;
  return true;
}

module.exports = { PREFIX, POINTS, list, verify, touch, create, remove, setEnabled, safe };
