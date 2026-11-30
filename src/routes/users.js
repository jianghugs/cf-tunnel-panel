'use strict';
/**
 * 用户与权限（多用户）路由。
 *
 * GET  /api/users          用户列表 + 权限点清单 + 内置管理员（root）信息
 * POST /api/users          新建用户（默认 role=viewer，只读）
 * POST /api/users/update   改角色 / 勾权限 / 重置密码 / 启用停用 / 备注
 * POST /api/users/delete   删除用户
 *
 * 只有拿到「用户与权限」权限点的人能调（admin 默认全通），总闸在 src/server.js。
 * 内置管理员（state.panel）不在用户表里：不许删、不许降权、不许改名。
 */
const {
  auditRecord,
  log,
  readBody,
  sendJson,
  saveState,
  state,
  secret,
  session,
  clearBasicCache,
  clientIpOf,
  authOf,
  users,
} = require('./_deps');

const NAME_RE = /^[\w.@-]{1,40}$/;
const PASS_MIN = 6;

function rootName() {
  return String((state.panel && state.panel.user) || '');
}

/**
 * 用户记录变了之后：清 Basic 缓存；
 * 只有「改口令 / 停用 / 删号」才踢掉他的全部会话——纯粹改角色或勾权限不踢，
 * 因为角色与权限每个请求都按当前记录重算，下一个请求就生效，没必要逼人重新登录。
 */
function afterChange(name, keepSid) {
  clearBasicCache();
  return name ? session.revokeUser(name, keepSid) : 0;
}

async function handle(p, req, res) {
  if (p === '/api/users' && req.method === 'GET') {
    const list = users.list().map(users.publicUser);
    return sendJson(res, 200, {
      ok: true,
      root: { user: rootName(), role: 'admin', roleLabel: users.ROLE_LABEL.admin, builtin: true },
      users: list,
      points: users.POINTS,
      roles: users.ROLES.map((r) => ({ key: r, label: users.ROLE_LABEL[r], perms: users.ROLE_POINTS[r] || [] })),
      minPass: PASS_MIN,
    });
  }

  if (p === '/api/users' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const name = String(body.user || '').trim();
      const pass = String(body.pass || '');
      const role = users.sanitizeRole(body.role);
      if (!NAME_RE.test(name)) throw new Error('用户名只能用字母数字和 . _ - @，1–40 个字符');
      if (name === rootName()) throw new Error('这个名字是内置管理员，换个用户名');
      if (users.find(name)) throw new Error(`用户 ${name} 已经存在了`);
      if (pass.length < PASS_MIN) throw new Error(`密码至少 ${PASS_MIN} 位`);
      const perms = role === 'custom' ? users.sanitizePerms(body.perms) : [];
      if (role === 'custom' && !perms.length) throw new Error('自定义角色至少要勾一项权限（不勾就等于只读，直接选「只读」更清楚）');
      const u = users.create({ user: name, pass, role, perms, note: body.note });
      saveState('users');
      clearBasicCache();
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '新建面板用户', target: `${name}（${users.ROLE_LABEL[u.role] || u.role}）` });
      log(`已新建面板用户 ${name}（${users.ROLE_LABEL[u.role] || u.role}）`, 'panel');
      return sendJson(res, 200, { ok: true, user: users.publicUser(u) });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (p === '/api/users/update' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const u = users.byId(body.id);
      if (!u) throw new Error('这个用户不存在（可能已经被删了）');
      if (u.user === rootName()) throw new Error('内置管理员不能在这里改，去「面板登录」那栏');
      const was = { role: u.role, perms: JSON.stringify(u.perms || []), enabled: u.enabled !== false };
      const patch = {};
      if (body.role !== undefined) patch.role = body.role;
      if (body.perms !== undefined) patch.perms = body.perms;
      if (body.enabled !== undefined) patch.enabled = body.enabled;
      if (body.note !== undefined) patch.note = body.note;
      if (body.pass) {
        const np = String(body.pass);
        if (np.length < PASS_MIN) throw new Error(`密码至少 ${PASS_MIN} 位`);
        patch.pass = np;
      }
      if (patch.role === 'custom' || (patch.role === undefined && u.role === 'custom')) {
        const want = patch.perms !== undefined ? users.sanitizePerms(patch.perms) : (Array.isArray(u.perms) ? u.perms : []);
        if ((patch.role === 'custom' || u.role === 'custom') && !want.length) throw new Error('自定义角色至少要勾一项权限');
      }
      const next = users.update(u.id, patch);
      const changedRole = was.role !== next.role || was.perms !== JSON.stringify(next.perms || []);
      const changedEnabled = was.enabled !== (next.enabled !== false);
      const kicked = (changedEnabled || patch.pass) ? afterChange(next.user, authOf(req).sid) : 0;
      saveState('users');
      auditRecord({
        actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200,
        action: patch.pass ? '重置用户密码' : changedEnabled ? (next.enabled === false ? '停用用户' : '启用用户') : changedRole ? '修改用户权限' : '修改用户备注',
        target: `${next.user}（${users.ROLE_LABEL[next.role] || next.role}）` + (kicked ? ` · ${kicked} 个会话失效` : ''),
      });
      log(`用户 ${next.user} 已更新为 ${users.ROLE_LABEL[next.role] || next.role}` + (kicked ? `，${kicked} 个会话已失效` : ''), 'panel');
      return sendJson(res, 200, { ok: true, user: users.publicUser(next), revoked: kicked, relogin: kicked > 0 });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (p === '/api/users/delete' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const u = users.byId(body.id);
      if (!u) throw new Error('这个用户不存在（可能已经被删了）');
      if (u.user === rootName()) throw new Error('内置管理员不能删');
      const name = u.user;
      users.remove(u.id);
      const kicked = afterChange(name, '');
      saveState('users');
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: 'POST', path: p, status: 200, action: '删除面板用户', target: `${name}` + (kicked ? ` · ${kicked} 个会话失效` : '') });
      log(`已删除面板用户 ${name}` + (kicked ? `（${kicked} 个会话已失效）` : ''), 'panel');
      return sendJson(res, 200, { ok: true, revoked: kicked });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  return false;
}

module.exports = { handle };
