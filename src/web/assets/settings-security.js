/* 设置页 · 账号与安全：二次验证 / 用户与权限 / 面板登录 / API 令牌
   从 settings.js 拆出（原 1388 行，2026-12-03）*/
'use strict';

// ---- 二次验证 TOTP ----
$('#btnTotpSetup').addEventListener('click', async () => {
  const b = $('#btnTotpSetup'); b.disabled = true;
  try {
    const d = await api('/api/totp/setup', { method: 'POST', body: {} });
    if (!d.ok) throw new Error(d.error || '生成失败');
    $('#totpSecret').value = d.secret;
    const qr = $('#totpQr');
    // 没拿到二维码就别留一个 src 空的 <img>：浏览器会给它画个破图标，看着像加载失败
    if (qr) {
      if (d.qr) { qr.src = d.qr; qr.hidden = false; } else { qr.removeAttribute('src'); qr.hidden = true; }
    }
    $('#totpBox').classList.remove('hidden');
    $('#totpCode').focus();
  } catch (e) { $('#totpMsg').textContent = '生成失败：' + e.message; }
  b.disabled = false;
});

$('#btnTotpEnable').addEventListener('click', async () => {
  const code = ($('#totpCode').value || '').trim();
  if (!/^\d{6}$/.test(code)) { $('#totpSetupMsg').textContent = '请输入 6 位数字'; return; }
  try {
    const d = await api('/api/totp/enable', { method: 'POST', body: { code } });
    if (!d.ok) throw new Error(d.error || '开启失败');
    $('#totpRecovery').textContent = (d.recoveryCodes || []).join('\n');
    $('#totpRecoveryBox').classList.remove('hidden');
    $('#totpSetupMsg').textContent = '已开启，下次登录需要验证码';
    toast('二次验证已开启', 'ok');
    await refresh();
  } catch (e) { $('#totpSetupMsg').textContent = e.message; }
});

$('#btnTotpRecovery').addEventListener('click', async () => {
  const code = ($('#totpRecoveryCode').value || '').trim();
  if (!code) { $('#totpRecoveryMsg').textContent = '要先输入当前验证码或一个旧恢复码'; return; }
  $('#totpRecoveryMsg').textContent = '生成中…';
  try {
    const r = await api('/api/totp/recovery', { method: 'POST', body: { code } });
    const box = $('#totpRecoveryNew');
    box.textContent = '新的恢复码（只显示这一次，请立刻抄下来）：\n\n' + (r.recovery || []).join('\n');
    box.classList.remove('hidden');
    $('#totpRecoveryCode').value = '';
    $('#totpRecoveryMsg').textContent = '已重新生成，旧恢复码全部作废';
    $('.hidden', '#totpRecoveryBox') && $('#totpRecoveryBox').classList.remove('hidden');
    $('#totpRecovery').textContent = (r.recovery || []).join('  ');
  } catch (e) { $('#totpRecoveryMsg').textContent = e.message; }
});

$('#btnTotpDisable').addEventListener('click', async () => {
  const code = ($('#totpDisableCode').value || '').trim();
  if (!code) { $('#totpDisableMsg').textContent = '要先输入一个验证码或恢复码'; return; }
  if (!confirm('确定关闭二次验证？关闭后只用口令就能登录。')) return;
  try {
    const d = await api('/api/totp/disable', { method: 'POST', body: { code } });
    if (!d.ok) throw new Error(d.error || '关闭失败');
    toast('二次验证已关闭', 'ok');
    $('#totpDisableCode').value = '';
    $('#totpBox').classList.add('hidden');
    await refresh();
  } catch (e) { $('#totpDisableMsg').textContent = e.message; }
});

// ---- 用户与权限（v0.29.73：多用户 + 逐用户权限点） ----
let UD = { root: {}, users: [], points: [], roles: [] };
let editId = '';

async function loadUsers() {
  const d = await api('/api/users');
  if (!d || d.ok === false) throw new Error((d && d.error) || '读不到用户列表');
  UD = d;
  renderUsers();
  if (window.__cfpSettingsBase) window.__cfpSettingsBase();
}

function permLabel(key) {
  const p = (UD.points || []).find((x) => x.key === key);
  return p ? p.label : key;
}

function renderUsers() {
  const tb = $('#userTable tbody');
  if (!tb) return;
  const pts = UD.points || [];
  const root = UD.root || {};
  const rows = [];
  rows.push(`<tr><td data-label="用户"><b>${esc(root.user || 'admin')}</b> <span class="tag acc">内置管理员</span></td><td data-label="角色"><span class="tag">管理员</span></td><td data-label="权限" class="muted">全部 ${pts.length} 项</td><td data-label="最后登录" class="mono">—</td><td data-label="状态"><span class="tag ok">启用</span></td><td data-label="操作" class="muted">不可修改</td></tr>`);
  for (const u of (UD.users || [])) {
    const perms = (u.perms || []).map((k) => `<span class="permchip">${esc(permLabel(k))}</span>`).join('') || '<span class="muted">只看不改</span>';
    const last = u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('zh-CN', { hour12: false }) : '从未登录';
    rows.push(`<tr class="${editId === u.id ? 'editing' : ''}"><td data-label="用户"><b>${esc(u.user)}</b>${u.note ? ` <span class="muted">${esc(u.note)}</span>` : ''}</td><td data-label="角色"><span class="tag">${esc(u.roleLabel || u.role)}</span></td><td data-label="权限">${perms}</td><td data-label="最后登录" class="mono">${esc(last)}</td><td data-label="状态">${u.enabled === false ? '<span class="tag err">已停用</span>' : '<span class="tag ok">启用</span>'}</td><td data-label="操作"><button class="sm ghost" data-uact="edit" data-id="${esc(u.id)}">改权限</button> <button class="sm ghost" data-uact="pass" data-id="${esc(u.id)}">改密码</button> <button class="sm ghost" data-uact="toggle" data-id="${esc(u.id)}">${u.enabled === false ? '启用' : '停用'}</button> <button class="sm ghost danger" data-uact="del" data-id="${esc(u.id)}">删除</button></td></tr>`);
    if (editId === u.id) {
      const boxes = pts.map((p) => `<label class="permopt"><input type="checkbox" class="chk" data-perm="${esc(p.key)}" ${(u.perms || []).includes(p.key) ? 'checked' : ''} /><b>${esc(p.label)}</b><em>${esc(p.hint || '')}</em></label>`).join('');
      const opts = (UD.roles || []).map((r) => `<option value="${esc(r.key)}" ${u.role === r.key ? 'selected' : ''}>${esc(r.label)}</option>`).join('');
      rows.push(`<tr class="editrow"><td colspan="6"><div class="editbox">
        <div class="row"><label class="muted">角色</label><select id="editRole">${opts}</select><label class="muted">备注</label><input id="editNote" value="${esc(u.note || '')}" placeholder="比如：值班同学" /></div>
        <div class="permgrid" id="editPerms">${boxes}</div>
        <div class="row" style="margin-top:10px"><button class="primary sm" id="btnEditSave">保存</button><button class="sm ghost" id="btnEditCancel">取消</button><span class="muted" id="editMsg"></span></div>
      </div></td></tr>`);
    }
  }
  tb.innerHTML = rows.join('');
}

async function saveUserEdit() {
  const u = (UD.users || []).find((x) => x.id === editId);
  if (!u) return;
  const role = $('#editRole').value;
  const perms = Array.from(document.querySelectorAll('#editPerms input[data-perm]:checked')).map((x) => x.dataset.perm);
  const note = $('#editNote').value.trim();
  try {
    const d = await api('/api/users/update', { method: 'POST', body: { id: editId, role, perms, note } });
    if (!d || d.ok === false) throw new Error((d && d.error) || '保存失败');
    editId = '';
    await loadUsers();
    toast('权限已更新，下一个请求就生效', 'ok');
  } catch (e) {
    if ($('#editMsg')) $('#editMsg').textContent = e.message;
  }
}

document.addEventListener('click', async (e) => {
  const tg = e.target;
  if (tg && tg.id === 'btnEditSave') return saveUserEdit();
  if (tg && tg.id === 'btnEditCancel') { editId = ''; renderUsers(); return; }
  const b = tg && tg.closest ? tg.closest('[data-uact]') : null;
  if (!b) return;
  const u = (UD.users || []).find((x) => x.id === b.dataset.id);
  if (!u) return;
  const act = b.dataset.uact;
  if (act === 'edit') { editId = editId === u.id ? '' : u.id; renderUsers(); return; }
  if (act === 'pass') {
    const np = prompt(`给 ${u.user} 设置新密码（至少 6 位）`);
    if (!np) return;
    try {
      const d = await api('/api/users/update', { method: 'POST', body: { id: u.id, pass: np } });
      if (!d || d.ok === false) throw new Error((d && d.error) || '改密码失败');
      toast(`已改 ${u.user} 的密码，该账号旧会话全部失效`, 'ok');
      await loadUsers();
    } catch (err) { toast('改密码失败：' + err.message, 'err'); }
    return;
  }
  if (act === 'toggle') {
    const on = u.enabled === false;
    try {
      const d = await api('/api/users/update', { method: 'POST', body: { id: u.id, enabled: on } });
      if (!d || d.ok === false) throw new Error((d && d.error) || '操作失败');
      toast(on ? `已启用 ${u.user}` : `已停用 ${u.user}，他的会话全部失效`, 'ok');
      await loadUsers();
    } catch (err) { toast('操作失败：' + err.message, 'err'); }
    return;
  }
  if (act === 'del') {
    if (!confirm(`删除用户 ${u.user}？删掉后他会立刻掉线，且不可恢复。`)) return;
    try {
      const d = await api('/api/users/delete', { method: 'POST', body: { id: u.id } });
      if (!d || d.ok === false) throw new Error((d && d.error) || '删除失败');
      if (editId === u.id) editId = '';
      toast(`已删除 ${u.user}`, 'ok');
      await loadUsers();
    } catch (err) { toast('删除失败：' + err.message, 'err'); }
  }
});

(function bindAddUser() {
  const btn = $('#btnAddUser');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const user = ($('#newUserName').value || '').trim();
    const pass = $('#newUserPass').value || '';
    const role = $('#newUserRole').value || 'viewer';
    const note = ($('#newUserNote').value || '').trim();
    if (!user) { $('#userMsg').textContent = '先填个用户名'; return; }
    if (pass.length < 6) { $('#userMsg').textContent = '密码至少 6 位'; return; }
    try {
      const d = await api('/api/users', { method: 'POST', body: { user, pass, role, note } });
      if (!d || d.ok === false) throw new Error((d && d.error) || '创建失败');
      $('#newUserName').value = '';
      $('#newUserPass').value = '';
      $('#newUserNote').value = '';
      $('#userMsg').textContent = `已创建 ${d.user.user}（${d.user.roleLabel}）` + (d.user.role === 'viewer' ? '——默认只读，要放开权限就点「改权限」' : '');
      await loadUsers();
      toast('用户已创建', 'ok');
    } catch (e) {
      $('#userMsg').textContent = e.message;
    }
  });
})();

// ---- API 令牌 ----
let TOK = [];
async function loadTokens() {
  const box = $('#tokenBody');
  if (!box) return;
  try {
    const d = await api('/api/tokens');
    TOK = d.items || [];
    const grid = $('#tokenPerms');
    if (grid && !grid.childElementCount) {
      grid.innerHTML = (d.points || []).map((p) => '<label class="permopt"><input class="chk" type="checkbox" value="' + esc(p.key) + '" /> ' + esc(p.label) + '</label>').join('');
    }
    if (!TOK.length) {
      box.innerHTML = '<tr><td colspan="5"><div class="empty">还没有令牌。上面填个名字、勾几个权限点就能生成。</div></td></tr>';
      if (window.__cfpSettingsBase) window.__cfpSettingsBase();
      return;
    }
    box.innerHTML = TOK.map((t) => '<tr>' +
      '<td><div>' + esc(t.name) + '</div><div class="sub">' + (t.enabled ? '启用中' : '已停用') + (t.expiresAt ? ' · ' + new Date(t.expiresAt).toLocaleDateString('zh-CN') + ' 到期' : '') + '</div></td>' +
      '<td class="mono">' + esc(t.hint) + '</td>' +
      '<td>' + ((t.perms || []).map((k) => '<span class="permchip">' + esc(k) + '</span>').join('') || '<span class="sub">只读</span>') + '</td>' +
      '<td>' + (t.lastUsedAt ? esc(new Date(t.lastUsedAt).toLocaleString('zh-CN', { hour12: false })) + '<div class="sub">' + (t.useCount || 0) + ' 次</div>' : '<span class="sub">从未使用</span>') + '</td>' +
      '<td class="nowrap"><button class="sm ghost" data-tok="toggle" data-id="' + esc(t.id) + '">' + (t.enabled ? '停用' : '启用') + '</button> ' +
      '<button class="sm danger" data-tok="del" data-id="' + esc(t.id) + '">吊销</button></td>' +
      '</tr>').join('');
  } catch (e) {
    box.innerHTML = '<tr><td colspan="5"><div class="empty">读不到令牌：' + esc(e.message) + '</div></td></tr>';
  }
  if (window.__cfpSettingsBase) window.__cfpSettingsBase();
}
document.addEventListener('DOMContentLoaded', () => {
  const body = $('#tokenBody');
  if (!body) return;
  loadTokens().catch(() => {});
  const btn = $('#btnTokenNew');
  if (btn) {
    btn.addEventListener('click', async () => {
      const perms = [...document.querySelectorAll('#tokenPerms input:checked')].map((x) => x.value);
      const msg = $('#tokenMsg');
      if (msg) msg.textContent = '';
      try {
        const r = await api('/api/tokens', { method: 'POST', body: { name: $('#tokenName').value, days: Number($('#tokenDays').value) || 0, perms } });
        const pre = $('#tokenNew');
        if (pre) {
          pre.classList.remove('hidden');
          pre.textContent = '令牌已生成（只显示这一次，复制走之后不再显示）：\n' + r.token;
        }
        $('#tokenName').value = '';
        loadTokens().catch(() => {});
      } catch (e) {
        if (msg) msg.textContent = e.message;
      }
    });
  }
  body.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-tok]');
    if (!b) return;
    const id = b.dataset.id;
    try {
      if (b.dataset.tok === 'del') {
        if (!confirm('吊销这个令牌？正在用它跑的脚本会立刻 401。')) return;
        await api('/api/tokens/delete', { method: 'POST', body: { id } });
      } else {
        const cur = TOK.find((t) => t.id === id);
        await api('/api/tokens/update', { method: 'POST', body: { id, enabled: !(cur && cur.enabled) } });
      }
      loadTokens().catch(() => {});
    } catch (e) {
      alert(e.message);
    }
  });
});

/* ---- 面板登录 + 「要求管理员必须开二次验证」（原在主 DOMContentLoaded 里）---- */
document.addEventListener('DOMContentLoaded', () => {
$('#btnPanelAuth').addEventListener('click', async () => {
  const user = $('#panelUser').value.trim();
  const pass = $('#panelPass').value;
  const oldPass = $('#panelOldPass').value;
  if (user && !pass) { $('#authMsg').textContent = '要设用户名就得一起填新密码'; return; }
  if (!user && !confirm('清空用户名 = 关闭面板登录，之后任何人打开这个地址都能直接进。确定要关吗？')) return;
  try {
    const body = { user, pass, oldPass };
    if (!user) body.confirmOff = 'yes';
    const d = await api('/api/panel-auth', { method: 'POST', body });
    $('#panelPass').value = '';
    $('#panelOldPass').value = '';
    if (d.relogin) {
      $('#authMsg').textContent = '口令已更新，所有登录已失效，正在跳转登录页…';
      toast(`口令已更新，已踢掉 ${d.revoked} 个会话`, 'ok');
      setTimeout(() => { location.href = '/login'; }, 900);
      return;
    }
    $('#authMsg').textContent = d.authEnabled ? '已开启登录（刷新后浏览器会要密码）' : '已关闭登录';
    toast(d.authEnabled ? '已开启面板登录' : '已关闭面板登录', 'ok');
  } catch (e) {
    $('#authMsg').textContent = e.message;
  }
});

// 强制二次验证是「开关」，点一下就生效（跟整页保存分开，避免改一个开关要先滚到底再点保存）
$('#togRequireTotp').addEventListener('change', async (e) => {
  const on = !!e.target.checked;
  try {
    await api('/api/settings', { method: 'POST', body: { security: { requireTotp: on } } });
    toast(on ? '已要求管理员必须开启二次验证' : '已取消强制二次验证', 'ok');
    // 这个开关是「点一下就生效」的（不走整页保存）→ 成功后重拍基线，别报「未保存」
    if (window.__cfpSettingsBase) window.__cfpSettingsBase();
  } catch (err) {
    e.target.checked = !on;
    if (window.__cfpSettingsBase) window.__cfpSettingsBase();
    toast(err.message, 'err', 9000);
  }
});
});

