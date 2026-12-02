'use strict';
/**
 * 面板用户表：多用户 + 逐用户权限。
 *
 * - 数据落在 state.users；每条 { id, user, pass(bcrypt), role, perms, enabled, note, createdAt, lastLoginAt }
 * - state.panel 仍是内置管理员（root），不在表里、不可删、不可降权 —— 免得把自己锁在外面。
 * - 角色只是权限预设；role='custom' 时按 perms 逐项放行。
 * - 白名单式：没列进任何权限点的写接口，非 admin 一律拒绝（漏配 = 更安全）。
 */

const crypto = require('crypto');
const secret = require('./secret');
const _state = require('./state');
const state = _state.stateProxy;

const ROLES = ['admin', 'operator', 'viewer', 'custom'];
const NAME_RE = /^[\w.@-]{1,40}$/;
const PASS_MIN = 6;

const POINTS = [
  { key: 'rules', label: '代理规则', hint: '增删改代理规则、模拟匹配、重推 Caddy、IP 黑白名单' },
  { key: 'tunnels', label: '隧道出口', hint: '新建/启停/删除隧道出口，公共主机名' },
  { key: 'shares', label: '一次性分享', hint: '建/删一次性分享链接' },
  { key: 'maintenance', label: '维护与静默', hint: '维护模式开关、静默告警' },
  { key: 'settings', label: '站点设置', hint: '标题、监听、404 文案、限流、Grafana 嵌入、其他节点' },
  { key: 'credentials', label: '凭证与口令', hint: 'Cloudflare 凭证、通知渠道、面板口令、二次验证' },
  { key: 'backups', label: '备份与回滚', hint: '备份、回滚、导入导出配置、版本回滚' },
  { key: 'logs', label: '日志与审计', hint: '面板日志、审计日志、Caddy 日志、访问统计' },
  { key: 'tools', label: '工具箱', hint: '链路自测、测速、二维码、Docker、域名体检、一键体检' },
  { key: 'users', label: '用户与权限', hint: '新建用户、改角色与权限、重置密码' },
  { key: 'sessions', label: '登录会话', hint: '查看并踢掉别人的会话' },
];

const POINT_KEYS = POINTS.map((p) => p.key);

/** 角色预设：viewer 空（只读）、operator 日常运维、admin 全通、custom 看 perms。 */
const ROLE_POINTS = {
  admin: POINT_KEYS.slice(),
  operator: ['rules', 'tunnels', 'shares', 'maintenance', 'tools', 'logs'],
  viewer: [],
  custom: [],
};

const ROLE_LABEL = { admin: '管理员', operator: '运维', viewer: '只读', custom: '自定义' };

function list() {
  if (!Array.isArray(state.users)) state.users = [];
  return state.users;
}

function byId(id) {
  const s = String(id || '');
  if (!s) return null;
  return list().find((u) => u.id === s) || null;
}

function find(name) {
  const n = String(name || '').trim();
  if (!n) return null;
  return list().find((u) => u.user === n) || null;
}

/** 某个用户实际拥有的权限点。 */
function effective(u) {
  if (!u) return [];
  if (u.role === 'custom') return (Array.isArray(u.perms) ? u.perms : []).filter((k) => POINT_KEYS.includes(k));
  return (ROLE_POINTS[u.role] || []).slice();
}

function sanitizeRole(role) {
  const r = String(role || '').trim();
  return ROLES.includes(r) ? r : 'viewer';
}

function sanitizePerms(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const k of arr) {
    const v = String(k || '').trim();
    if (POINT_KEYS.includes(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

function newId() {
  return 'u' + crypto.randomBytes(6).toString('hex');
}

/** 给前端看的用户对象：绝不带口令哈希。 */
function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    user: u.user,
    role: u.role,
    roleLabel: ROLE_LABEL[u.role] || u.role,
    perms: effective(u),
    custom: u.role === 'custom' ? (Array.isArray(u.perms) ? u.perms : []).slice() : null,
    enabled: u.enabled !== false,
    note: String(u.note || ''),
    createdAt: Number(u.createdAt) || 0,
    lastLoginAt: Number(u.lastLoginAt) || 0,
  };
}

function create({ user, pass, role = 'viewer', perms = [], note = '', slot = '' }) {
  const name = String(user || '').trim();
  list().push({
    id: newId(),
    user: name,
    pass: pass ? secret.hash(String(pass)) : '',
    role: sanitizeRole(role),
    perms: sanitizePerms(perms),
    slot: slot || '',
    enabled: true,
    note: String(note || '').slice(0, 80),
    createdAt: Date.now(),
    lastLoginAt: 0,
  });
  return find(name);
}

function update(id, patch = {}) {
  const u = byId(id);
  if (!u) return null;
  if (patch.role !== undefined) u.role = sanitizeRole(patch.role);
  if (patch.perms !== undefined) u.perms = sanitizePerms(patch.perms);
  if (patch.enabled !== undefined) u.enabled = !!patch.enabled;
  if (patch.note !== undefined) u.note = String(patch.note || '').slice(0, 80);
  if (patch.pass) u.pass = secret.hash(String(patch.pass));
  if (u.role !== 'custom') u.perms = [];   // 换回预设角色就清掉自定义项，避免降级后残留
  return u;
}

function remove(id) {
  const arr = list();
  const i = arr.findIndex((u) => u.id === String(id || ''));
  if (i < 0) return null;
  return arr.splice(i, 1)[0];
}

/** 记一次登录：把上一次挪到 prev，再写本次。 */
function touchLogin(name, ip = '') {
  const u = find(name);
  if (u) {
    u.prevLoginAt = Number(u.lastLoginAt) || 0;
    u.prevLoginIp = String(u.lastLoginIp || '');
    u.lastLoginAt = Date.now();
    if (ip) u.lastLoginIp = String(ip);
  }
  return u;
}

/**
 * 旧的两个单槽位卡片（/api/viewer、/api/operator）落到这里：
 * 用 slot 字段认「只留一个」的语义，实体仍然是用户表里的一条普通记录。
 * 返回 { user, hasPass, prev, revokedUser }，revokedUser 交给调用方去踢会话。
 */
function upsertSlot(slot, input = {}) {
  const name = String(input.user || '').trim();
  const pass = String(input.pass || '');
  const cur = list().find((u) => u.slot === slot) || null;
  if (!name) {
    if (cur) remove(cur.id);
    return { user: '', hasPass: false, prev: cur ? cur.user : '', revokedUser: cur ? cur.user : '' };
  }
  if (!NAME_RE.test(name)) throw new Error('账号只能用字母数字和 . _ - @，1–40 个字符');
  if (pass && pass.length < PASS_MIN) throw new Error(`密码至少 ${PASS_MIN} 位`);
  const clash = find(name);
  if (clash && (!cur || clash.id !== cur.id)) throw new Error(`用户 ${name} 已经存在了`);
  if (cur && cur.user === name) {
    if (pass) {
      cur.pass = secret.hash(pass);
      cur.enabled = true;
      return { user: name, hasPass: true, prev: '', revokedUser: name };
    }
    if (!cur.pass) throw new Error('这个账号还要给一个密码');
    return { user: name, hasPass: true, prev: '', revokedUser: '' };
  }
  if (!pass) throw new Error('首次设置这个账号要同时给密码');
  const prev = cur ? cur.user : '';
  if (cur) remove(cur.id);
  create({ user: name, pass, role: slot === 'operator' ? 'operator' : 'viewer', slot });
  return { user: name, hasPass: true, prev, revokedUser: prev && prev !== name ? prev : name };
}

module.exports = {
  ROLES, ROLE_LABEL, POINTS, POINT_KEYS, ROLE_POINTS, NAME_RE, PASS_MIN,
  list, byId, find, effective, sanitizeRole, sanitizePerms,
  publicUser, create, update, remove, touchLogin, upsertSlot, newId,
};
