'use strict';
/**
 * 首次配置向导（页面 /setup）。
 * 只做「引导 + 调现成接口」：真正干活的是 /api/settings、/api/cf/verify、
 * /api/cf/tunnels/quick、/api/routes、/api/diag，向导自己只加状态读写（/api/onboard）。
 */
(function () {
  const $ = (sel) => document.querySelector(sel);
  let ST = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function setMsg(sel, text, kind) {
    const el = $(sel);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'hint' + (kind === 'err' ? ' err' : kind === 'ok' ? ' ok' : '');
  }

  function renderProgress() {
    if (!ST) return;
    const box = $('#obSteps');
    if (box) {
      box.innerHTML = ST.steps.map((s, i) => `
        <div class="obstep${s.done ? ' done' : ''}">
          <span class="obstep-n">${s.done ? '✓' : i + 1}</span>
          <div class="obstep-t"><b>${esc(s.label)}</b><span>${esc(s.detail)}</span></div>
        </div>`).join('');
    }
    const n = ST.steps.filter((s) => s.done).length;
    const sub = $('#obProgSub');
    if (sub) sub.textContent = `${n} / ${ST.steps.length} 步完成` + (ST.done ? ' · 已完成过' : ST.skipped ? ' · 已选择先跳过' : '');
    const card = $('#obSkipCard');
    if (card) card.classList.toggle('hidden', !!ST.done);
  }

  function prefill() {
    if (!ST || !$('#obAcc')) return;
    if (!$('#obAcc').value) $('#obAcc').value = ST.cf.accountId || '';
    if (!$('#obZone').value) $('#obZone').value = ST.cf.zoneId || '';
    const th = $('#obTokenHint');
    if (th) th.textContent = ST.cf.hasToken ? '已保存过 token；不改就留空' : '还没保存过 token';
    const svc = $('#obService');
    if (svc && !svc.dataset.init) { svc.value = 'http://127.0.0.1:8080'; svc.dataset.init = '1'; }
    const rup = $('#obRuleUp');
    if (rup && !rup.dataset.init) { rup.value = 'http://127.0.0.1:' + (ST.panelPort || 8090); rup.dataset.init = '1'; }
  }

  async function reload() {
    ST = await api('/api/onboard');
    renderProgress();
    prefill();
  }

  // ---- 第 1 步：凭证 ----
  async function saveCf() {
    const token = $('#obToken').value.trim();
    const accountId = $('#obAcc').value.trim();
    const zoneId = $('#obZone').value.trim();
    if (!token && !(ST && ST.cf.hasToken)) return setMsg('#obMsg1', '先粘一个 API Token 进来', 'err');
    if (!accountId) return setMsg('#obMsg1', 'Account ID 也要填（建隧道要用）', 'err');
    setMsg('#obMsg1', '保存中…');
    const cf = { accountId, zoneId };
    if (token) cf.token = token;
    try {
      await api('/api/settings', { method: 'POST', body: { cf } });
    } catch (e) {
      return setMsg('#obMsg1', '保存失败：' + e.message, 'err');
    }
    setMsg('#obMsg1', '已保存，正在验证 token…');
    let v = {};
    try {
      v = await api('/api/cf/verify');
    } catch (e) {
      v = { ok: false, token: e.message };
    }
    const accs = (v.accounts || []).map((a) => a.name).join('、');
    const zs = (v.zones || []).map((z) => z.name).join('、');
    const sug = v.suggest || {};
    if (!$('#obAcc').value && sug.accountId) $('#obAcc').value = sug.accountId;
    if (!$('#obZone').value && sug.zoneId) $('#obZone').value = sug.zoneId;
    const filled = (!$('#obAcc').value || sug.zoneId || sug.accountId);
    if (filled) {
      try { await api('/api/settings', { method: 'POST', body: { cf: { accountId: $('#obAcc').value.trim(), zoneId: $('#obZone').value.trim() } } }); } catch {}
    }
    await reload();
    if (v.ok) setMsg('#obMsg1', `验证通过：token ${v.token || '有效'}${accs ? ' · 账号 ' + accs : ''}${zs ? ' · 域名 ' + zs : ''}`, 'ok');
    else setMsg('#obMsg1', '没读通：' + (v.token || '检查 token 的权限（要 Cloudflare Tunnel:Edit + DNS:Edit）'), 'err');
    $('#obToken').value = '';
  }

  // ---- 第 2 步：一键建出口 ----
  function renderQuick(out) {
    const box = $('#obStep2Out');
    if (!box) return;
    box.classList.remove('hidden');
    const rows = (out.steps || []).map((s) => `
      <div class="obres${s.ok ? ' ok' : ' err'}">
        <span class="obres-n">${s.ok ? '✓' : '✗'}</span>
        <div><b>${esc(s.name)}</b>${s.detail ? `<span>${esc(s.detail)}</span>` : ''}</div>
      </div>`).join('');
    const plan = out.plan ? `<pre class="log">${esc(out.plan.map((x) => `${x.step}. ${x.note}\n   ${x.api}`).join('\n'))}</pre>` : '';
    const url = out.url ? `<div class="hint">公网地址：${esc(out.url)}${out.publicStatus ? ' → HTTP ' + esc(out.publicStatus) : ''}</div>` : '';
    box.innerHTML = rows + plan + url;
  }

  async function quick(dry) {
    const hostname = $('#obHost').value.trim().toLowerCase();
    if (!hostname) return setMsg('#obMsg2', '先填公网域名，例如 panel.example.com', 'err');
    const service = $('#obService').value.trim();
    setMsg('#obMsg2', dry ? '生成计划…' : '正在建：隧道 → token → ingress → CNAME → 本机出口 → 公网自测（约 30 秒）');
    const body = { hostname, service, name: $('#obName').value.trim(), addLocal: true };
    if (dry) body.dry = true;
    try {
      const out = await api('/api/cf/tunnels/quick', { method: 'POST', body });
      renderQuick(out);
      if (!dry) {
        setMsg('#obMsg2', out.ok ? '出口已建好并启动' : '有步骤没成功，看下面标红那条', out.ok ? 'ok' : 'err');
        if (out.hostname && !$('#obRuleHost').value) $('#obRuleHost').value = out.hostname;
        await reload();
      } else {
        setMsg('#obMsg2', '这是计划，确认没问题点「开始建」', 'ok');
      }
    } catch (e) {
      setMsg('#obMsg2', e.message, 'err');
      if (e.payload) renderQuick(e.payload);
    }
  }

  // ---- 第 3 步：面板入口规则 ----
  async function addRule() {
    const host = $('#obRuleHost').value.trim().toLowerCase();
    const up = $('#obRuleUp').value.trim();
    if (!host) return setMsg('#obMsg3', '先填域名', 'err');
    setMsg('#obMsg3', '读取现有规则…');
    const d = await api('/api/state');
    const routes = ((d.state || d) || {}).routes || [];
    const exist = routes.find((r) => String(r.host || '').toLowerCase() === host && (!r.path || r.path === '/'));
    if (exist) {
      setMsg('#obMsg3', '这个域名已经有入口规则了，跳过', 'ok');
      return;
    }
    const next = routes.concat([{ name: '面板入口（向导创建）', host, path: '/', upstream: up, enabled: true }]);
    setMsg('#obMsg3', '提交给 Caddy…');
    try {
      await api('/api/routes', { method: 'POST', body: { routes: next } });
      setMsg('#obMsg3', '规则已建好并推给 Caddy', 'ok');
      await reload();
    } catch (e) {
      if (e.payload && e.payload.code === 'GUARD') setMsg('#obMsg3', '面板护栏拦下了：' + e.message + '（确认无误可在「代理规则」页强制提交）', 'err');
      else setMsg('#obMsg3', e.message, 'err');
    }
  }

  // ---- 第 4 步：公网自测 + 完成 ----
  async function diag() {
    const host = ($('#obRuleHost').value || $('#obHost').value || '').trim().toLowerCase();
    if (!host) return setMsg('#obMsg4', '先在上面填域名', 'err');
    setMsg('#obMsg4', '跑链路体检（六段，十几秒）…');
    const out = $('#obDiagOut');
    try {
      const d = await api('/api/diag?host=' + encodeURIComponent(host) + '&public=1');
      if (out) {
        out.classList.remove('collapsed');
        out.textContent = (d.steps || []).map((s) => `${s.status === 'ok' ? '✓' : s.status === 'warn' ? '!' : '✗'} ${s.name}：${s.detail}`).join('\n')
          + `\n\n结论：${(d.verdict || {}).text || ''}`;
      }
      const lvl = (d.verdict || {}).level;
      setMsg('#obMsg4', lvl === 'ok' ? '全链路正常，可以点「完成配置」了' : `卡在「${(d.verdict || {}).at}」：${(d.verdict || {}).text}`, lvl === 'ok' ? 'ok' : 'err');
      await reload();
    } catch (e) {
      if (out) { out.classList.remove('collapsed'); out.textContent = '体检失败：' + e.message; }
      setMsg('#obMsg4', e.message, 'err');
    }
  }

  async function finish() {
    setMsg('#obMsg4', '提交…');
    try {
      await api('/api/onboard/complete', { method: 'POST', body: {} });
      toast('首次配置完成，去总览看看', 'ok');
      setTimeout(() => { location.href = '/'; }, 600);
    } catch (e) {
      setMsg('#obMsg4', e.message, 'err');
    }
  }

  async function skip() {
    try {
      await api('/api/onboard/skip', { method: 'POST', body: {} });
      toast('已跳过，可以在「设置 → 首次配置向导」重新打开', 'warn', 5000);
      setTimeout(() => { location.href = '/'; }, 600);
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    reload().catch((e) => setMsg('#obMsg1', '读状态失败：' + e.message, 'err'));
    const on = (sel, fn) => { const el = $(sel); if (el) el.addEventListener('click', fn); };
    on('#obVerify', saveCf);
    on('#obCreate', () => quick(false));
    on('#obDry', () => quick(true));
    on('#obRule', addRule);
    on('#obDiag', diag);
    on('#obFinish', finish);
    on('#obSkip', skip);
  });
})();
