'use strict';
/**
 * 权限判定：把「写接口」映射到 11 个权限点，再按用户的角色/权限项放行。
 *
 * - 读（GET/HEAD）一律放行：只读账号也能看全部状态。
 * - 写：admin 全通；其它角色看权限点（角色是预设，custom 逐项勾）。
 * - 白名单式：没映射到任何权限点的写接口，非 admin 一律拒绝（新接口漏配 = 更安全）。
 *
 * 映射表按路径前缀写，边界用类正则，避免 /api/tunnels 顺带放进 /api/tunnels-x。
 */

const users = require('./users');

const POINT_PATHS = {
  rules: [/^\/api\/routes(\/|$)/, /^\/api\/rules(\/|$)/, /^\/api\/match$/, /^\/api\/caddy\/push$/, /^\/api\/security\/(deny|allow)$/],
  tunnels: [/^\/api\/tunnels?(\/|$)/, /^\/api\/cf\/tunnels\/[^/]+\/(hostnames|ingress)(\/|$)/, /^\/api\/cf\/ingress$/],
  shares: [/^\/api\/shares(\/|$)/],
  maintenance: [/^\/api\/maintenance$/, /^\/api\/monitor\/(mute|unmute)$/],
  settings: [/^\/api\/settings$/, /^\/api\/peers(\/|$)/, /^\/api\/onboard(\/|$)/, /^\/api\/domains(\/|$)/],
  credentials: [/^\/api\/cf(\/|$)/, /^\/api\/domains(\/|$)/, /^\/api\/panel-auth$/, /^\/api\/totp(\/|$)/, /^\/api\/notify(\/|$)/, /^\/api\/drill$/],
  backups: [/^\/api\/backups(\/|$)/, /^\/api\/backup(\/|$)/, /^\/api\/import$/, /^\/api\/config(\/|$)/, /^\/api\/versions\/rollback$/],
  logs: [/^\/api\/logs(\/|$)/, /^\/api\/audit(\/|$)/, /^\/api\/caddy\/log$/, /^\/api\/client-errors$/, /^\/api\/access(\.csv)?$/, /^\/api\/security\/attempts$/],
  tools: [/^\/api\/curl$/, /^\/api\/ws-test$/, /^\/api\/bench(\/|$)/, /^\/api\/qr$/, /^\/api\/docker(\/|$)/, /^\/api\/diag$/, /^\/api\/selfcheck(\/|$)/, /^\/api\/certwatch(\/|$)/],
  users: [/^\/api\/users(\/|$)/, /^\/api\/viewer$/, /^\/api\/operator$/],
  sessions: [/^\/api\/sessions(\/|$)/],
};

/**
 * 只读账号也能用的「探测类」POST：只读本地配置、或打**已配置**的上游，一个字节都不写。
 * 故意不含 /api/curl —— 它能朝任意 URL 发请求，等于给只读账号一个内网探测跳板。
 */
const RO_SAFE = new Set(['/api/match', '/api/rules/test', '/api/ws-test']);

/**
 * 读接口里也要认权限点的两组 —— 其余 GET 仍然「只读账号也能看」。
 * 审计/日志里带着别人的 IP 与操作痕迹、备份包能被直接下载，这是管理面数据而不是面板状态。
 * /api/sessions 故意不在表里：它本来就按角色收窄成「只返回自己的会话」，不算越权面。
 */
const READ_POINTS = [
  [POINT_PATHS.logs, 'logs'],
  [POINT_PATHS.backups, 'backups'],
  // 完整的 Caddy 配置里有 basic_auth 的 bcrypt hash（/api/routes 的 publicRoute 已经把它换成 hasPassword 了）。
  // 只读账号看这个等于绕过了那层脱敏 → 归到 rules 权限点。
  [[/^\/api\/caddy\/config$/], 'rules'],
];

/** 这条 GET 归属于哪个权限点（不在表里返回 null）。 */
function readPointOf(pathname) {
  const p = String(pathname || '/').split('?')[0];
  for (const [res, key] of READ_POINTS) for (const re of res) if (re.test(p)) return key;
  return null;
}

const pointMeta = {};
for (const p of users.POINTS) pointMeta[p.key] = p;

/** 这条写请求属于哪个权限点（没映射返回 null）。 */
function pointOf(pathname) {
  const p = String(pathname || '/').split('?')[0];
  for (const key of Object.keys(POINT_PATHS)) {
    if (POINT_PATHS[key].some((re) => re.test(p))) return key;
  }
  return null;
}

/** auth 里带的权限快照（checkAuth 每次请求都按当前记录重算，所以降权立刻生效）。 */
function permsOf(auth) {
  if (!auth) return [];
  if (Array.isArray(auth.perms)) return auth.perms;
  if (auth.role === 'admin' || !auth.role) return users.POINT_KEYS.slice();
  return users.ROLE_POINTS[auth.role] || [];
}

function can(auth, point) {
  const role = (auth && auth.role) || 'admin';
  if (role === 'admin') return true;
  return permsOf(auth).includes(point);
}

/** 这个账号能不能做任何写操作（前端据此禁用按钮；后端仍逐条判）。 */
function canWrite(auth) {
  const role = (auth && auth.role) || 'admin';
  if (role === 'admin') return true;
  return permsOf(auth).length > 0;
}

/**
 * @param auth  checkAuth 的结果对象（含 role / perms）
 * @param method HTTP 方法
 * @param pathname 请求路径
 */
function check(auth, method, pathname) {
  const m = String(method || 'GET').toUpperCase();
  const p = String(pathname || '/').split('?')[0];
  const role = (auth && auth.role) || 'admin';
  if (role === 'admin') return { ok: true };
  if (p === '/api/logout') return { ok: true };            // 谁都能退出登录
  if (m === 'GET' || m === 'HEAD') {
    const rp = readPointOf(p);
    if (!rp) return { ok: true };
    if (can(auth, rp)) return { ok: true };
    const rmeta = pointMeta[rp];
    return { ok: false, error: `没有权限：需要「${rmeta ? rmeta.label : rp}」权限`, code: 'forbidden', point: rp };
  }
  // 「看」不等于「改」：模拟匹配 / 上游连通 / WS 自检都只读配置，只读账号也该能用。
  if (role === 'viewer' && RO_SAFE.has(p)) return { ok: true };
  if (role === 'viewer') return { ok: false, error: '当前是只读账号，不能修改任何配置', code: 'readonly' };
  const point = pointOf(p);
  if (!point) return { ok: false, error: '这个操作没有对非管理员开放', code: 'forbidden' };
  if (can(auth, point)) return { ok: true };
  const meta = pointMeta[point];
  return { ok: false, error: `没有权限：需要「${meta ? meta.label : point}」权限`, code: 'forbidden', point };
}

module.exports = {
  check, can, canWrite, pointOf, permsOf,
  POINT_PATHS, POINTS: users.POINTS, POINT_KEYS: users.POINT_KEYS, ROLE_POINTS: users.ROLE_POINTS, ROLE_LABEL: users.ROLE_LABEL,
};
