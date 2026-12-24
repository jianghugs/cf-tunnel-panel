/* 设置页 · 运维：域名到期表 / 配置即代码 / 版本与回滚 / 首次配置向导 / 异地备份
   从 settings.js 拆出（原 1388 行，2026-12-03）*/
'use strict';

// ---- 域名到期表（手填；「试自动查」先问 Cloudflare registrar 再退到公开 RDAP）
let domainList = [];
function renderDomains() {
  const box = $('#domainRows');
  if (!box) return;
  if (!domainList.length) {
    box.innerHTML = '<div class="empty empty-inline">还没填域名。填了到期日，面板每天比对一次，提前 30 天提醒。</div>';
    return;
  }
  box.innerHTML = '<div class="domhead"><span>域名</span><span>到期日</span></div>'
    + domainList.map((d, i) => `<div class="domrow" data-i="${i}">
      <input class="mono" data-dk="host" placeholder="example.com" value="${esc(d.host || '')}" />
      <input data-dk="expiresOn" type="date" value="${esc(d.expiresOn || '')}" title="留空 = 这条不参与提醒" />
      <button class="sm ghost" data-probe="1" title="先问 Cloudflare，再按 IANA 找注册局和注册商的 RDAP；都查不到就只能手填">试自动查</button>
      <button class="sm ghost" data-del="1">删</button>
    </div>`).join('');
}
function collectDomains() {
  const box = $('#domainRows');
  if (!box) return [];
  return [...box.querySelectorAll('.domrow')]
    .map((r) => ({
      host: ((r.querySelector('[data-dk="host"]') || {}).value || '').trim(),
      expiresOn: ((r.querySelector('[data-dk="expiresOn"]') || {}).value || '').trim(),
    }))
    .filter((d) => d.host);
}
async function loadDomains() {
  try {
    const d = await api('/api/domains');
    domainList = d.domains || [];
    renderDomains();
  } catch (e) { /* 域名卡读不到不该影响其它设置 */ }
  if (window.__cfpSettingsBase) window.__cfpSettingsBase();
}
async function saveDomains() {
  const msg = $('#domainMsg');
  const rows = collectDomains();
  const noExp = rows.filter((d) => !d.expiresOn);
  if (noExp.length) {
    const names = noExp.map((d) => d.host).join('、');
    if (msg) msg.textContent = `${names} 还没填到期日 —— 留空这条就不会提醒，填上再保存。`;
    toast('有域名没填到期日', 'err');
    return;
  }
  try {
    const d = await api('/api/domains', { method: 'POST', body: { domains: rows } });
    domainList = d.domains || [];
    renderDomains();
    if (msg) msg.textContent = `已保存 ${domainList.length} 个域名`;
    toast('域名到期表已保存', 'ok');
    if (window.__cfpSettingsBase) window.__cfpSettingsBase();   // 这张卡单独保存 → 清掉「未保存」
  } catch (e) {
    if (msg) msg.textContent = '保存失败：' + e.message;
    toast('保存失败：' + e.message, 'err');
  }
}

// ---------- 配置即代码 ----------
let cfgSnaps = [];

function renderCfgDiff(d) {
  const box = $('#cfgDiff');
  if (!d) { box.innerHTML = ''; return; }
  const part = (label, list) => list.length
    ? `<div class="hint" style="margin:2px 0">${label}：${list.map((x) => `<code class="mono">${esc(x.kind)}/${esc(x.name || x.id)}</code>`).join('、')}</div>`
    : '';
  const changed = (d.changed || []).map((x) => `<tr><td class="mono">${esc(x.kind)}</td><td>${esc(x.name || x.id)}</td><td class="mono">${esc((x.fields || []).join(', '))}</td></tr>`).join('');
  box.innerHTML =
    `<div class="row" style="margin-top:6px"><span class="tag">+${(d.added || []).length}</span><span class="tag">-${(d.removed || []).length}</span><span class="tag">~${(d.changed || []).length}</span>${d.settingsChanged ? '<span class="tag warn">设置也变了</span>' : ''}</div>` +
    part('新增', d.added || []) + part('删除', d.removed || []) +
    (changed ? `<div class="tbl-wrap"><table class="stackable"><thead><tr><th>类型</th><th>名字</th><th>变了的字段</th></tr></thead><tbody>${changed}</tbody></table></div>` : '');
}

async function loadCfgSnaps() {
  try {
    const d = await api('/api/config/snapshots');
    cfgSnaps = d.items || [];
    $('#cfgSnapCount').textContent = String(cfgSnaps.length);
    $('#cfgSnaps').innerHTML = cfgSnaps.length
      ? `<table class="stackable"><thead><tr><th>时间</th><th>文件</th><th>大小</th><th>操作</th></tr></thead><tbody>${cfgSnaps.map((x) => `<tr><td class="mono">${esc(fmtTime(x.at))}</td><td class="mono">${esc(x.file)}</td><td class="mono">${kb(x.bytes)}</td><td><button class="mini" data-cfgsnap="${esc(x.file)}">填回编辑器</button></td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">还没有快照（点「存一份快照」或应用一次配置）</div>';
  } catch (e) {
    $('#cfgSnaps').innerHTML = `<div class="hint">${esc(e.message)}</div>`;
  }
}

function bindCfg() {
  const msg = $('#cfgMsg');
  $('#btnCfgLoad').addEventListener('click', async () => {
    try {
      const d = await api('/api/config');
      $('#cfgText').value = JSON.stringify(d.config, null, 2);
      msg.textContent = '已载入当前声明';
    } catch (e) { msg.textContent = e.message; }
  });
  const readCfg = () => {
    try { return JSON.parse($('#cfgText').value || '{}'); } catch (e) { throw new Error('JSON 解析失败：' + e.message); }
  };
  $('#btnCfgDry').addEventListener('click', async () => {
    try {
      const cfg = readCfg();
      const d = await api('/api/config/apply', { method: 'POST', body: { config: cfg, dry: true } });
      renderCfgDiff(d.diff);
      msg.textContent = `预览：${d.routes} 条规则 / ${d.tunnels} 个出口${d.touchesTunnels ? '（会重启出口）' : ''}`;
    } catch (e) { msg.textContent = e.message; toast(e.message, 'err'); }
  });
  $('#btnCfgApply').addEventListener('click', async () => {
    let cfg;
    try { cfg = readCfg(); } catch (e) { msg.textContent = e.message; return; }
    const applyCfg = async (force) => {
      msg.textContent = '应用中…';
      return api('/api/config/apply', { method: 'POST', body: force ? { config: cfg, force: true } : { config: cfg } });
    };
    if (!confirm('用这份配置整份替换？routes 会全量替换，apply 前会自动存一份快照。')) return;
    try {
      let d;
      try {
        d = await applyCfg(false);
      } catch (e) {
        if (e.status === 409 && e.payload && e.payload.code === 'GUARD') {
          const list = (e.payload.issues || []).map((x, i) => `${i + 1}. ${x.reason}`).join('\n');
          if (!confirm(`这份配置有问题：\n\n${list}\n\n仍然要应用吗？`)) { msg.textContent = '已取消'; return; }
          d = await applyCfg(true);
        } else {
          throw e;
        }
      }
      renderCfgDiff(d.diff);
      msg.textContent = `已应用：${d.routes} 条规则 / ${d.tunnels} 个出口（快照 ${d.file}）`;
      toast('配置已应用', 'ok');
      loadCfgSnaps();
      if (typeof refresh === 'function') refresh();
    } catch (e) { msg.textContent = e.message; toast('应用失败：' + e.message, 'err'); }
  });
  $('#btnCfgSnap').addEventListener('click', async () => {
    try { const d = await api('/api/config/snapshot', { method: 'POST', body: {} }); msg.textContent = '已存快照 ' + d.file; loadCfgSnaps(); }
    catch (e) { msg.textContent = e.message; }
  });
  $('#btnCfgDrift').addEventListener('click', async () => {
    try {
      const d = await api('/api/config/drift');
      if (!d.hasBaseline) { msg.textContent = '还没有「应用过」的基线（应用一次配置后才有）'; renderCfgDiff(null); return; }
      renderCfgDiff(d.drift);
      const n = (d.drift.added || []).length + (d.drift.removed || []).length + (d.drift.changed || []).length;
      msg.textContent = n ? `相对上次应用有 ${n} 处差异（可能有人手改过面板）` : '与上次应用的声明一致';
    } catch (e) { msg.textContent = e.message; }
  });
  $('#cfgSnaps').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-cfgsnap]');
    if (!b) return;
    try {
      const d = await api('/api/config/snapshots');
      const row = (d.items || []).find((x) => x.file === b.dataset.cfgsnap);
      if (!row) throw new Error('这份快照不在了');
      const r = await api('/api/config/snapshot?file=' + encodeURIComponent(row.file));
      $('#cfgText').value = JSON.stringify(r.config, null, 2);
      msg.textContent = '已填入 ' + row.file + '（改完点「预览差异」再应用）';
    } catch (x) { toast(x.message, 'err'); }
  });
}

/* ---- 版本与回滚（v0.29.61）---- */
function verTime(ts) { try { return new Date(Number(ts) || 0).toLocaleString(); } catch { return '—'; } }
function verSize(n) { return n ? Math.round(Number(n) / 1048576) + ' MB' : '—'; }

function renderVersionRun(d) {
  const box = $('#verRun');
  if (!box) return;
  const p = d && d.pending;
  const r = d && d.lastRun;
  box.innerHTML = '';
  const add = (html) => { const row = document.createElement('div'); row.innerHTML = html; box.appendChild(row); };
  if (p && p.version) {
    add('<span class="tag warn">排队中</span> 目标 <b>' + p.version + '</b>（' + verTime(p.at)
      + '，由 ' + (p.by || '—') + ' 发起）—— 宿主机每分钟处理一次，最多等 1 分钟。');
  }
  if (r && r.version) {
    add('<span class="tag ' + (r.ok ? 'ok' : 'err') + '">上次回滚 ' + (r.ok ? '成功' : '失败') + '</span> 目标 <b>'
      + r.version + '</b> · 退出码 ' + r.exitCode + ' · 用时 ' + (r.seconds || '—') + 's · ' + verTime(r.finishedAt));
    if (Array.isArray(r.tail) && r.tail.length) {
      const pre = document.createElement('pre');
      pre.className = 'log collapsed';
      pre.style.marginTop = '8px';
      pre.textContent = r.tail.join('\n');
      box.appendChild(pre);
    }
  }
  if (!box.textContent.trim()) box.textContent = '还没有回滚记录。';
}

async function loadVersions() {
  const list = $('#verList');
  if (!list) return;
  let d;
  try { d = await api('/api/versions'); }
  catch (e) { list.innerHTML = '<div class="hint err">读不到版本信息：' + (e.message || e) + '</div>'; return; }
  const cur = d.current || '';
  if ($('#verCur')) $('#verCur').textContent = '当前 ' + (cur || '—');
  const imgs = d.images || [];
  if ($('#verAvail')) {
    $('#verAvail').textContent = d.available === false ? ('读不到 Docker：' + (d.error || '')) : (imgs.length + ' 个版本');
  }
  if (!imgs.length) {
    list.innerHTML = '<div class="empty">没有找到 cf-tunnel-panel 的版本镜像</div>';
  } else {
    const rows = imgs.map((x) => {
      const isCur = x.tag === cur ? ' <span class="tag ok">当前</span>' : '';
      return '<tr><td class="mono">' + x.tag + isCur + '</td><td>' + verTime(x.created) + '</td><td>' + verSize(x.size)
        + '</td><td class="mono muted">' + (x.id || '') + '</td><td><button class="sm ghost" data-pick="' + x.tag + '">选它</button></td></tr>';
    }).join('');
    list.innerHTML = '<table class="tbl"><thead><tr><th>版本</th><th>构建时间</th><th>大小</th><th>镜像</th><th></th></tr></thead><tbody>'
      + rows + '</tbody></table>';
    list.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => {
      const inp = $('#verInput');
      if (inp) { inp.value = b.dataset.pick; inp.focus(); }
      const msg = $('#verMsg');
      if (msg) { msg.textContent = '再点一次「回滚到这个版本」确认'; msg.className = 'muted'; }
    }));
  }
  renderVersionRun(d);
  if (d.pending && d.pending.version) setTimeout(loadVersions, 5000);
}

async function doRollback() {
  const inp = $('#verInput');
  const msg = $('#verMsg');
  const v = ((inp && inp.value) || '').trim();
  if (!/^\d+\.\d+\.\d+$/.test(v)) {
    if (msg) { msg.textContent = '版本号要写成 0.29.58 这种三段式'; msg.className = 'muted err'; }
    return;
  }
  const cur = (($('#verCur') && $('#verCur').textContent) || '').replace('当前 ', '').trim();
  if (v === cur) {
    if (msg) { msg.textContent = '当前已经是 ' + v + ' 了'; msg.className = 'muted err'; }
    return;
  }
  if (!window.confirm('确认把面板回滚到 ' + v + '？\n\n容器会重建，15–30 秒内不可用；当前版本 ' + cur + ' 的镜像还留着，随时可以改回去。')) return;
  const btn = $('#btnRollback');
  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/versions/rollback', { method: 'POST', body: { version: v, confirm: v } });
    if (msg) { msg.textContent = '已排队，宿主机每分钟处理一次…'; msg.className = 'muted'; }
    toast('回滚请求已排队：' + (r.version || v), 'ok');
    if (inp) inp.value = '';
    await loadVersions();
  } catch (e) {
    if (msg) { msg.textContent = e.message || String(e); msg.className = 'muted err'; }
    toast(e.message || '回滚请求失败', 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  if (!$('#sec-version')) return;
  const rf = $('#btnVerRefresh');
  if (rf) rf.addEventListener('click', loadVersions);
  const rb = $('#btnRollback');
  if (rb) rb.addEventListener('click', doRollback);
  loadVersions();
});

// ---- 首次配置向导入口（v0.29.78）----
async function loadOnboard() {
  const tag = $('#obState');
  const det = $('#obDetail');
  if (!tag) return;
  try {
    const d = await api('/api/onboard');
    const stateText = d.configured ? (d.done ? '已配置' : (d.skipped ? '已跳过' : '待完成')) : '未配置';
    tag.textContent = stateText;
    tag.className = 'tag ' + (d.configured && d.done ? 'ok' : (d.skipped ? '' : 'warn'));
    if (det) {
      const steps = (d.steps || []).map((s) => (s.done ? '✔ ' : '✗ ') + (s.name || s.key || '') + (s.detail ? '（' + s.detail + '）' : '')).join('；');
      det.textContent = 'Cloudflare 凭证：' + ((d.cf && d.cf.accountId) ? '已保存' : '还没填') + '。进度：' + (steps || '—');
    }
  } catch (e) {
    tag.textContent = '读不到';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  loadOnboard().catch(() => {});
  const b = $('#btnOnboardOpen');
  if (b) b.addEventListener('click', async () => {
    try { await api('/api/onboard/reset', { method: 'POST', body: {} }); } catch (e) { /* 本来就是干净的一样 */ }
    location.href = '/setup';
  });
});

// ---- 异地备份（SSH，v0.29.79）----
async function loadRemoteBackup() {
  const tag = $('#rbState');
  if (!tag) return;
  try {
    const d = await api('/api/backup/remote');
    const c = d.cfg || {};
    const set = (id, v) => { const el = $(id); if (el) el.value = v == null ? '' : v; };
    set('#rbHost', c.host);
    set('#rbPort', c.port || 22);
    set('#rbUser', c.user || 'root');
    set('#rbDir', c.dir || '/root/cfp-backup');
    set('#rbKeep', c.keep || 7);
    set('#rbHours', c.hours || 24);
    if ($('#rbEnabled')) $('#rbEnabled').checked = c.enabled === true;
    if ($('#rbKeyHint')) {
      $('#rbKeyHint').textContent = c.hasKey
        ? '已保存私钥（' + (c.keyHint || '指纹未知') + '），要换就重新粘一份再点「保存私钥」'
        : '还没有私钥：把目标机登录用的私钥粘进来';
    }
    const configured = !!c.host && c.hasKey;
    const lastOk = (d.last || {}).ok;
    tag.textContent = !configured ? '未配置' : (lastOk === false ? '上次失败' : '已配置');
    tag.className = 'tag ' + (!configured ? '' : (lastOk === false ? 'err' : 'ok'));
    const L = d.last || {};
    if ($('#rbLast')) {
      $('#rbLast').textContent = L.at
        ? '上次运行：' + new Date(L.at).toLocaleString() + ' · ' + (L.ok ? '成功' : '失败') + ' · ' + (L.msg || '')
        : '还没跑过备份';
    }
  } catch (e) {
    tag.textContent = '读不到';
    tag.className = 'tag err';
  }
  if (window.__cfpSettingsBase) window.__cfpSettingsBase();
}

function rbBody() {
  const num = (id, dft) => { const v = Number($(id) ? $(id).value : ''); return Number.isFinite(v) && v > 0 ? v : dft; };
  return {
    enabled: !!($('#rbEnabled') && $('#rbEnabled').checked),
    host: ($('#rbHost') ? $('#rbHost').value : '').trim(),
    port: num('#rbPort', 22),
    user: ($('#rbUser') ? $('#rbUser').value : '').trim() || 'root',
    dir: ($('#rbDir') ? $('#rbDir').value : '').trim() || '/root/cfp-backup',
    keep: num('#rbKeep', 7),
    hours: num('#rbHours', 24),
  };
}

function rbMsg(text, bad) {
  const el = $('#rbMsg');
  if (!el) return;
  el.textContent = text;
  el.className = 'hint' + (bad ? ' err' : '');
}

document.addEventListener('DOMContentLoaded', () => {
  loadRemoteBackup().catch(() => {});
  const save = $('#btnRbSave');
  if (save) save.addEventListener('click', async () => {
    try {
      await api('/api/backup/remote', { method: 'POST', body: rbBody() });
      rbMsg('配置已保存' + (rbBody().enabled ? '，主实例会按间隔自动备份' : '（定时备份未启用）'), false);
      await loadRemoteBackup();
    } catch (e) { rbMsg('保存失败：' + (e.message || e), true); }
  });
  const key = $('#btnRbKey');
  if (key) key.addEventListener('click', async () => {
    const pem = ($('#rbKey') ? $('#rbKey').value : '').trim();
    if (!pem) return rbMsg('先把私钥粘到上面的框里', true);
    try {
      const r = await api('/api/backup/remote/key', { method: 'POST', body: { key: pem } });
      if ($('#rbKey')) $('#rbKey').value = '';
      rbMsg('私钥已保存（' + (r.keyHint || '') + '），建议顺手点一下「测试连接」', false);
      await loadRemoteBackup();
    } catch (e) { rbMsg('私钥保存失败：' + (e.message || e), true); }
  });
  const test = $('#btnRbTest');
  if (test) test.addEventListener('click', async () => {
    rbMsg('正在连…', false);
    try {
      const r = await api('/api/backup/remote/test', { method: 'POST', body: {} });
      rbMsg(r.message || '连通正常', false);
    } catch (e) { rbMsg('连不上：' + (e.message || e), true); }
  });
  const run = $('#btnRbRun');
  if (run) run.addEventListener('click', async () => {
    run.disabled = true;
    rbMsg('正在打包上传…', false);
    try {
      const r = await api('/api/backup/remote/run', { method: 'POST', body: {} });
      rbMsg('已推送 ' + r.name + '（' + (r.size / 1048576).toFixed(2) + ' MB → ' + r.remote + '）', false);
    } catch (e) { rbMsg('备份失败：' + (e.message || e), true); }
    finally { run.disabled = false; loadRemoteBackup().catch(() => {}); }
  });
});

/* ---- 域名到期表绑定 + 配置即代码初始化（原在主 DOMContentLoaded 里）---- */
document.addEventListener('DOMContentLoaded', () => {
if ($('#btnSaveDomains')) $('#btnSaveDomains').addEventListener('click', saveDomains);
if ($('#btnAddDomain')) $('#btnAddDomain').addEventListener('click', () => { domainList.push({ host: '', expiresOn: '' }); renderDomains(); });
if ($('#domainRows')) $('#domainRows').addEventListener('click', async (e) => {
  const row = e.target.closest('.domrow');
  if (!row) return;
  const i = Number(row.dataset.i);
  if (e.target.closest('[data-del]')) { domainList.splice(i, 1); renderDomains(); return; }
  if (e.target.closest('[data-probe]')) {
    const msg = $('#domainMsg');
    const host = ((row.querySelector('[data-dk="host"]') || {}).value || '').trim();
    if (!host) { if (msg) msg.textContent = '先填域名再试'; return; }
    if (msg) msg.textContent = '正在查 ' + host + '…';
    try {
      const r = await api('/api/domains/probe', { method: 'POST', body: { host } });
      if (r.ok && r.expiresOn) {
        row.querySelector('[data-dk="expiresOn"]').value = r.expiresOn;
        if (msg) msg.textContent = `查到了（${r.source}）：${r.expiresOn}，记着点保存`;
      } else if (msg) msg.textContent = '自动查没查到' + (r.error ? `：${r.error}` : '') + '，请直接手填到期日';
    } catch (err) { if (msg) msg.textContent = '查不到：' + err.message; }
  }
});
loadDomains();
  bindCfg();
  loadCfgSnaps();
});

