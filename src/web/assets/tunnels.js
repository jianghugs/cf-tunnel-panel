/* 隧道出口页 */
'use strict';
(function () {


function fmtDur(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  if (n < 60) return `${n} 秒`;
  const m = Math.floor(n / 60);
  if (m < 60) return `${m} 分 ${n % 60} 秒`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时 ${m % 60} 分`;
  const d = Math.floor(h / 24);
  return `${d} 天 ${h % 24} 小时`;
}
let ST = null;
let openedOnce = {};
// CF 侧的 hostname → Service：面板改不了的那一半，只读展示 + 一键对齐到本机 Caddy
let CI = null;

async function loadCfIngress(force) {
  try {
    CI = await api('/api/cf/ingress' + (force ? '?nocache=1' : ''));
  } catch (e) {
    CI = { error: e.message };
  }
  return CI;
}

/**
 * 这条出口在 Cloudflare 侧指向哪（只在配置了 CF API 时显示）。
 * 只有「面板里确实有这条域名的规则」才给「改成 :8080」按钮 ——
 * 没有规则时把 ingress 改到 8080 会让 Caddy 404，等于把这个站点弄挂。
 */
function cfIngressRow(t, d) {
  if (!CI || CI.error) return '';
  // v0.29.174：/api/cf/ingress 的 id 是 Cloudflare 隧道 UUID，而这里的 t.id 是 8 位面板短 id
  // （真正的关联字段是 t.tokenTunnelId）—— 以前拿 x.id === t.id 永远匹配不上，整行「CF 侧」都不显示。
  const cfTid = String(t.tokenTunnelId || '');
  const row = (CI.tunnels || []).find((x) => x.id === cfTid || x.id === t.id);
  if (!row || !(row.ingress || []).length) return '';
  const items = row.ingress.map((x) => {
    const toCaddy = /:(8080)$/.test(x.service);
    const hasRule = (d.state.routes || []).some((r) => String(r.host || '').toLowerCase() === x.hostname);
    const tip = 'Cloudflare 侧这条公共主机名指向哪里（面板的代理规则只有在指向本机 Caddy :8080 之后才生效）';
    const body = `<span class="tag ${toCaddy ? '' : (hasRule ? 'warn' : '')}" title="${esc(tip)}">${esc(x.hostname)} → ${esc(x.service || '—')}</span>`;
    if (toCaddy) return body;
    if (!hasRule) return body + '<span class="tag" title="这条域名没有对应的面板规则，Cloudflare 直接打到该端口、不经过面板 Caddy">直连端口</span>';
    // 改 ingress 的接口只认 36 位 CF 隧道 UUID（row.id），传面板短 id 会 404 —— 以前这里传的是 t.id
    return body + `<button class="sm ghost" data-cfset="${esc(row.id)}|${esc(x.hostname)}" title="把 Cloudflare 侧这条改成指向本机 Caddy :8080，交给面板规则处理">改成 :8080</button>`;
  }).join(' ');
  return `<div class="row" data-live="cf"><span class="muted">CF 侧：</span>${items}</div>`;
}

function exitCard(t, d) {
  const rt = rtOf(t.id, d);
  const url = rt.publicUrl || rt.url || '';
  const scoped = (d.state.routes || []).filter((r) => r.tunnelId === t.id).length;
  const isNamed = t.mode === 'named';
  const metricsWarn = t.metricsPort && (d.state.tunnels || []).some((x) => x.id !== t.id && String(x.metricsPort) === String(t.metricsPort))
    ? '<span class="tag warn">metrics 端口与其他出口冲突</span>' : '';
  const tokenWarn = isNamed && !t.hasToken ? '<span class="tag warn" title="命名隧道必须有 Cloudflare 给的 token">还没填 Token</span>' : '';
  const hostWarn = isNamed && !String(t.publicHostname || '').trim() ? '<span class="tag warn" title="命名隧道要有公网域名才能被访问">还没填公网域名</span>' : '';
  return `<div class="card" data-id="${esc(t.id)}">
    <div class="hd">
      <h2>${esc(t.name || t.id)}</h2>
      <span class="tag">${isNamed ? '命名隧道' : '快速隧道'}</span>
      <span data-live="pill">${statusPill(rt.status)}</span>
      ${scoped ? `<span class="tag" title="绑定到这条出口的规则数（其他规则全局生效）">${scoped} 条仅限此出口</span>` : ''}
      ${metricsWarn}
      ${tokenWarn}
      ${hostWarn}
      <div class="right">
        <div class="menu">
          <button class="sm ghost" data-menu="1" aria-haspopup="true" aria-expanded="false" title="重启 / 启动 / 停止 / 二维码…">操作 ⋯</button>
          <div class="menu-pop hidden">
            <button type="button" data-act="restart">重启（域名不变）</button>
            <button type="button" data-act="start">启动</button>
            <button type="button" data-act="stop">停止</button>
            <button type="button" data-act="qr">二维码</button>
            <button type="button" data-act="copy">复制地址</button>
            <button type="button" data-act="dup">复制成新出口</button>
          </div>
        </div>
        <button class="sm danger" data-act="del" title="删除这条出口（会第二次确认）">删除</button>
      </div>
    </div>
    <div class="bd stack">
      <div class="row" data-live="url">${liveRow(t, d)}</div>
      ${cfIngressRow(t, d)}
      <details ${openedOnce[t.id] ? 'open' : ''} data-edit>
        <summary>出口设置</summary>
        <div class="stack" style="margin-top:10px">
          <div class="form-grid">
            <div class="field"><label>名字</label><input data-k="name" aria-label="名字" value="${esc(t.name)}" /></div>
            <div class="field"><label>模式</label>
              <select data-k="mode" aria-label="模式">
                <option value="quick" ${t.mode !== 'named' ? 'selected' : ''}>快速隧道</option>
                <option value="named" ${t.mode === 'named' ? 'selected' : ''}>命名隧道</option>
              </select>
            </div>
            ${isNamed
              ? `<div class="field"><label>入口与去向</label><div class="muted">命名隧道的入口由 Cloudflare 决定（隧道 → 公共主机名，Service 指向本机 Caddy <code class="mono">127.0.0.1:8080</code>）；进了 Caddy 之后由本页下面的<b>代理规则</b>按域名/路径决定去向，所以这里没有可填的上游地址。</div></div>`
              : `<div class="field"><label>上游地址</label><input data-k="origin" aria-label="上游地址" value="${esc(t.origin)}" /></div>`}
            <div class="field"><label>公网域名</label><input data-k="publicHostname" aria-label="公网域名" value="${esc(t.publicHostname || '')}" placeholder="dsh.example.com" />
              <div class="muted" style="margin-top:4px">必须和 Cloudflare → 隧道 → 公共主机名里填的那个域名一致（快速隧道可留空）</div></div>
          </div>
          <div class="form-grid">
            <div class="field"><label>Tunnel Token ${t.hasToken ? '（已保存，留空不改）' : ''}</label>
              <input data-k="token" aria-label="Tunnel Token" type="password" placeholder="${t.hasToken ? '已配置，留空不改' : '粘贴 eyJ 开头的那一串（不是整条 docker 命令）'}" autocomplete="off" />
              <div class="muted" style="margin-top:4px">${t.tokenTunnelId
                ? `当前 token 属于隧道 <code class="mono">${esc(t.tokenTunnelId.slice(0, 8))}…${esc(t.tokenTunnelId.slice(-4))}</code>`
                : (t.hasToken
                  ? '<span style="color:var(--err)">已保存的 token 解析不了（像是整条命令或复制不全），请重新粘贴</span>'
                  : (isNamed ? '还没有 token：Cloudflare 该隧道页里复制 <code>--token</code> 后面那一串' : '快速隧道不需要 token'))}</div>
            </div>
            <div class="field"><label>协议</label>
              <select data-k="protocol" aria-label="协议">
                ${['auto', 'http2', 'quic'].map((x) => `<option value="${x}" ${t.protocol === x ? 'selected' : ''}>${x}</option>`).join('')}
              </select>
            </div>
            <div class="field"><label>日志级别</label>
              <select data-k="loglevel" aria-label="日志级别">
                ${['debug', 'info', 'warn', 'error'].map((x) => `<option value="${x}" ${t.loglevel === x ? 'selected' : ''}>${x}</option>`).join('')}
              </select>
            </div>
            <div class="field"><label>metrics 端口</label><input data-k="metricsPort" aria-label="metrics 端口" value="${esc(t.metricsPort || '')}" placeholder="留空不用" /></div>
            <div class="field"><label>额外参数</label><input data-k="extraArgs" aria-label="额外参数" value="${esc(t.extraArgs || '')}" placeholder="--edge-ip-version 4" /></div>
          </div>
          <div class="row">
            <button class="primary" data-act="save">保存并重启</button>
            <span class="muted" data-msg></span>
          </div>
        </div>
      </details>
    </div>
  </div>`;
}

function liveRow(t, d) {
  const rt = rtOf(t.id, d);
  const url = rt.publicUrl || rt.url || '';
  const errText = rt.fatal ? 'Token 无效 · 已停止自动重试' : (rt.lastError ? String(rt.lastError).slice(0, 70) : '');
  const tags = [
    errText ? `<span class="tag err" title="${esc(rt.lastError || '')}">${esc(errText)}</span>` : '',
    rt.pid ? `<span class="tag">pid ${rt.pid}</span>` : '',
    rt.uptimeSec ? `<span class="tag" title="本次运行时长">已运行 ${fmtDur(rt.uptimeSec)}</span>` : '',
    (!rt.fatal && rt.reconnects) ? `<span class="tag warn" title="启动后 cloudflared 异常退出并自动重连的次数；持续增长说明网络或 token 有问题">重连 ×${rt.reconnects}</span>` : '',
    // 网络层重连（进程没退出）：访客感知是「网站抽了一下」，但以前面板上完全看不到
    (rt.flaps10m >= 3) ? `<span class="tag warn" title="cloudflared 到 Cloudflare 边缘的连接在抖：最近 10 分钟 ${rt.flaps10m} 次，本次启动累计 ${rt.flaps} 次${rt.lastFlapAt ? '，最近一次 ' + new Date(rt.lastFlapAt).toLocaleTimeString() : ''}。改协议为 http2 通常更稳">网络重连 ×${rt.flaps10m}</span>`
      : (rt.flaps ? `<span class="tag" title="本次启动后累计网络重连 ${rt.flaps} 次（偶发属正常）">网络重连 ×${rt.flaps}</span>` : ''),
  ].join('');
  return (url
    ? `<a class="mono" href="${esc(url)}" target="_blank" rel="noreferrer">${esc(url)}</a><button class="sm ghost" data-act="copy">复制</button>`
    : '<span class="muted">还没有公网地址（启动后会显示）</span>') + tags;
}

/** 只改状态/地址这些小片段，绝不重建卡片 —— 否则正在输入的出口设置会被 5 秒轮询清空。 */
function updateLive() {
  $$('#tunnelList > .card').forEach((card) => {
    const id = card.dataset.id;
    const t = (ST.state.tunnels || []).find((x) => x.id === id);
    if (!t) return;
    const rt = rtOf(id, ST);
    const pill = card.querySelector('[data-live="pill"]');
    if (pill) pill.innerHTML = statusPill(rt.status);
    const row = card.querySelector('[data-live="url"]');
    if (row) row.innerHTML = liveRow(t, ST);
  });
}

let renderedIds = '';

function render() {
  const box = $('#tunnelList');
  const list = (ST.state.tunnels || []);
  if (!list.length) {
    box.innerHTML = '<div class="card"><div class="empty"><span class="big">⇄</span>还没有隧道出口，点右上角「新建出口」</div></div>';
    return;
  }
  box.innerHTML = list.map((t) => exitCard(t, ST)).join('');
  renderedIds = list.map((t) => t.id).join(',');
  $$('#tunnelList [data-edit]').forEach((el) => el.addEventListener('toggle', () => {
    const id = el.closest('[data-id]').dataset.id;
    openedOnce[id] = el.open;
  }));
}

function collect(card) {
  const g = (k) => {
    const el = card.querySelector(`[data-k="${k}"]`);
    return el ? el.value.trim() : '';
  };
  const body = {
    name: g('name'), mode: g('mode'), origin: g('origin'), publicHostname: g('publicHostname'),
    protocol: g('protocol'), loglevel: g('loglevel'), metricsPort: g('metricsPort'), extraArgs: g('extraArgs'),
  };
  const tok = g('token');
  if (tok) body.token = tok;
  return body;
}

async function act(card, action) {
  const id = card.dataset.id;
  const t = (ST.state.tunnels || []).find((x) => x.id === id);
  const msg = card.querySelector('[data-msg]');
  try {
    if (action === 'save') {
      if (msg) msg.textContent = '保存中…';
      const r = await api('/api/tunnels/' + id, { method: 'POST', body: collect(card) });
      if (window.__cfpSetUnsaved) window.__cfpSetUnsaved('tunnels', false);
      if (r && r.selfRestart) {
        // 这条隧道就是当前页面进来的那条，重启会把本页连接掐断 —— 别报错，等着重连
        toast('已保存。正在重启这条隧道（它就是当前入口），约 3 秒后自动重连', 'ok');
        if (msg) msg.textContent = '正在重启入口隧道，稍后自动重连…';
        setTimeout(() => location.reload(), 3200);
        return;
      }
      toast('已保存并重启该出口', 'ok');
      await refresh(true);
      return;
    }
    if (action === 'del') {
      if (!confirm(`删除出口「${t.name}」？\n它下面绑定的专属规则会失效（规则本身保留），云端隧道不会被删除。`)) return;
      await api(`/api/tunnels/${id}/delete`, { method: 'POST' });
      toast('已删除', 'ok');
      await refresh(true);
      return;
    }
    if (action === 'dup') {
      const body = { name: (t.name || '出口') + ' 副本', mode: t.mode, origin: t.origin, token: t.token || '', publicHostname: '', protocol: t.protocol, loglevel: t.loglevel, metricsPort: '', extraArgs: t.extraArgs };
      delete body.token;
      await api('/api/tunnels', { method: 'POST', body });
      toast('已复制为新出口（token 需要重新填）', 'ok');
      await refresh(true);
      return;
    }
    if (action === 'qr') {
      const url = rtOf(id, ST).publicUrl || rtOf(id, ST).url;
      if (!url) return toast('这个出口还没有公网地址', 'err');
      const d = await api('/api/qr?text=' + encodeURIComponent(url));
      const w = window.open('', '_blank');
      if (w) w.document.write(`<title>二维码</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#0b0f14"><div style="text-align:center;color:#e6edf3;font:14px sans-serif"><img src="${d.dataUrl}" style="width:320px;background:#fff;padding:12px;border-radius:12px"/><div style="margin-top:10px;word-break:break-all">${esc(url)}</div></div></body>`);
      return;
    }
    if (action === 'copy') {
      const r0 = rtOf(id, ST) || {};
      return copyText(r0.publicUrl || r0.url || '');
    }
    const r = await api(`/api/tunnels/${id}/${action}`, { method: 'POST' });
    if (r && r.selfStop) {
      toast('已停止这条隧道 —— 它就是当前入口，这个地址很快就打不开了。要用局域网地址（http://本机IP:8090）把它启动回来', 'err');
      setTimeout(() => refresh(true), 1500);
      return;
    }
    if (r && r.selfRestart) {
      toast('正在重启这条隧道（它就是当前入口），约 3 秒后自动重连', 'ok');
      setTimeout(() => location.reload(), 3200);
      return;
    }
    toast(action === 'start' ? '正在启动…' : action === 'stop' ? '正在停止…' : '正在重启…', 'ok');
    setTimeout(() => refresh(true), 1200);
  } catch (e) {
    toast('操作失败：' + e.message, 'err');
    if (msg) msg.textContent = e.message;
  }
}

async function refresh(force) {
  try {
    ST = await loadState(force);
    paintHealth(ST);
    $('#caddyListenHint').textContent = (ST.state.settings && ST.state.settings.caddyListen) || ':8080';
    const ids = (ST.state.tunnels || []).map((t) => t.id).join(',');
    // 出口集合没变就只改状态片段，绝不重建卡片 —— 否则正在输入的「出口设置」会被 5 秒轮询清空
    if (force || ids !== renderedIds) render();
    else updateLive();
  } catch (e) {
    toast('读取状态失败：' + e.message, 'err');
  }
}


/* 出口级流量：访问日志里的 Host 归属到具体出口（命名隧道按 publicHostname，快速按当前域名） */
function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

async function loadExitStats() {
  const box = $('#exitStatsBody');
  if (!box) return;
  const hours = Number(($('#exitStatsHours') || {}).value || 24);
  try {
    const d = await api(`/api/tunnels/stats?hours=${hours}`);
    const rows = (d.tunnels || []).map((t) => `<tr>
      <td data-label="出口"><b>${esc(t.name)}</b> <span class="tag">${t.mode === 'named' ? '命名' : '快速'}</span></td>
      <td class="mono muted" data-label="域名">${esc(t.host || '（还没有公网域名）')}</td>
      <td class="mono" data-label="请求">${t.count}</td>
      <td class="mono ${t.err5 ? 'err-hint' : ''}" data-label="5xx">${t.err5}</td>
      <td class="mono" data-label="4xx">${t.err4}</td>
      <td class="mono" data-label="p95">${t.p95 ? t.p95 + 'ms' : '—'}</td>
      <td class="mono muted" data-label="流量">${fmtBytes(t.bytes)}</td>
    </tr>`).join('');
    const others = (d.other && d.other.hosts) || [];
    const otherRow = others.length
      ? `<details class="longtail" style="margin-top:8px"><summary>另外 ${d.other.count} 条请求打在不属于任何出口的域名上（点开看是哪些）</summary><div class="hint">${others.map((x) => `<span class="mono">${esc(x.host)} ×${x.count}</span>`).join('、')}</div></details>`
      : '';
    box.innerHTML = `<div class="tbl-wrap"><table class="stackable">
      <thead><tr><th>出口</th><th>域名</th><th>请求</th><th>5xx</th><th>4xx</th><th>p95</th><th>流量</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="empty">还没有出口</td></tr>'}</tbody>
    </table></div>${otherRow}`;
  } catch (e) {
    box.innerHTML = `<div class="hint warn">读取失败：${esc(e.message)}</div>`;
  }
}

// 从监控页的告警点过来时，定位到对应出口
function focusExit() {
  const id = new URLSearchParams(location.search).get('focus');
  if (!id) return;
  const el = document.querySelector(`#tunnelList [data-id="${id}"]`);
  if (!el) { toast('这个出口不在当前列表里（可能刚被删掉）', 'warn'); return; }
  if (el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.setAttribute('data-focused', '1');
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1600);
}

function boot() {
  $('#btnStartAll').addEventListener('click', async () => {
    try { await api('/api/tunnels/start-all', { method: 'POST' }); toast('正在启动全部出口', 'ok'); setTimeout(() => refresh(true), 1500); }
    catch (e) { toast(e.message, 'err'); }
  });
  $('#btnStopAll').addEventListener('click', async () => {
    try { await api('/api/tunnels/stop-all', { method: 'POST' }); toast('正在停止全部出口', 'ok'); setTimeout(() => refresh(true), 1200); }
    catch (e) { toast(e.message, 'err'); }
  });
  $('#btnAdd').addEventListener('click', () => {
    const nc = $('#newCard');
    if (nc) nc.classList.remove('hidden');   // 概览里默认收起，点了才展开
    if (nc && nc.scrollIntoView) nc.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const el = $('#newName');
    if (el) el.focus();
  });
  // 命令面板「新建出口」带 ?newtunnel=1 过来，直接展开表单
  if (/[?&]newtunnel=1/.test(location.search)) $('#btnAdd').click();
  // 出口卡片里任何输入都算「未保存」，保存成功后由 saveTunnel 清掉
  document.addEventListener('input', (e) => {
    if (e.target.closest && e.target.closest('#tunnelList, #newTunnel')) {
      if (window.__cfpSetUnsaved) window.__cfpSetUnsaved('tunnels', true);
    }
  });
  // 命名隧道：把 token 框从 password 改成普通文本框（v0.29.172）—— 之前 Edge 的密码管理器会把
  // 保存的面板密码自动填进这个 password 框，把粘贴的 token 覆盖掉，提交时变成 400。
  // 前端先解一遍 token（base64 JSON {a,t,s}），把隧道 ID 显示出来，粘错了一眼能看见。
  function parseTunnelToken(raw) {
    const src = String(raw || '').trim();
    if (!src) return { ok: false, error: '命名隧道需要填 Tunnel Token' };
    const m = src.match(/eyJ[A-Za-z0-9_\-+/=]{20,}/);
    if (!m) {
      return { ok: false, error: '这看起来不是隧道 token：应是以 eyJ 开头的 184 位长串（现在只有 ' + src.length + ' 位）。在 Cloudflare → 网络 → Tunnels → 该隧道 → 配置 里复制 --token 后面那一串' };
    }
    try {
      let b64 = m[0].replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
      while (b64.length % 4) b64 += '=';
      const obj = JSON.parse(atob(b64));
      if (!obj || typeof obj.a !== 'string' || typeof obj.t !== 'string' || typeof obj.s !== 'string') {
        return { ok: false, error: 'token 解出来缺 a / t / s 字段，不像是 Cloudflare 隧道 token' };
      }
      return { ok: true, token: m[0], accountId: obj.a, tunnelId: obj.t, stripped: src !== m[0] };
    } catch (e) {
      return { ok: false, error: 'token 解析失败：不是合法的 base64 JSON（可能复制时断了）' };
    }
  }
  const syncNamedBox = () => {
    const named = $('#newMode').value === 'named';
    $('#newNamedBox').classList.toggle('hidden', !named);
    const nh = $('#newNamedHint');
    if (nh) nh.classList.toggle('hidden', !named);
    if (!named) {
      const th = $('#newTokenHint');
      if (th) { th.textContent = ''; th.className = 'hint hidden'; }
    }
  };
  const showTokenHint = () => {
    const box = $('#newTokenHint');
    if (!box) return;
    const raw = ($('#newToken').value || '').trim();
    if (!raw) { box.textContent = ''; box.className = 'hint hidden'; return; }
    const r = parseTunnelToken(raw);
    box.className = 'hint ' + (r.ok ? 'ok' : 'err');
    box.textContent = r.ok
      ? '✓ 格式正确：将接入隧道 ' + r.tunnelId + '（账户 ' + r.accountId.slice(0, 8) + '…）' + (r.stripped ? '，已从粘贴内容里自动提取' : '')
      : r.error;
  };
  $('#newMode').addEventListener('change', syncNamedBox);
  if ($('#newToken')) $('#newToken').addEventListener('input', showTokenHint);
  if ($('#newToken')) $('#newToken').addEventListener('change', showTokenHint);
  syncNamedBox();
  $('#btnCreate').addEventListener('click', async () => {
    const mode = $('#newMode').value;
    const body = {
      name: $('#newName').value.trim() || '新出口',
      mode,
      origin: $('#newOrigin').value.trim() || 'http://127.0.0.1:8080',
    };
    if (mode === 'named') {
      const tk = parseTunnelToken($('#newToken').value);
      body.publicHostname = $('#newHost').value.trim();
      if (!tk.ok) {
        $('#newMsg').textContent = tk.error;
        showTokenHint();
        return toast(tk.error, 'err');
      }
      body.token = tk.token;
    }
    try {
      $('#newMsg').textContent = '创建中…';
      await api('/api/tunnels', { method: 'POST', body });
      $('#newMsg').textContent = '';
      $('#newName').value = ''; $('#newToken').value = ''; $('#newHost').value = '';
      showTokenHint();
      toast('已创建，正在启动', 'ok');
      await refresh(true);
    } catch (e) {
      $('#newMsg').textContent = e.message;
      toast('创建失败：' + e.message, 'err');
    }
  });
  $('#tunnelList').addEventListener('click', async (e) => {
    const mb = e.target.closest('[data-menu]');
    if (mb) {
      const wrap = mb.closest('.menu');
      const pop = wrap && wrap.querySelector('.menu-pop');
      const open = pop && !pop.classList.contains('hidden');
      document.querySelectorAll('#tunnelList .menu-pop').forEach((x) => x.classList.add('hidden'));
      document.querySelectorAll('#tunnelList [data-menu]').forEach((x) => x.setAttribute('aria-expanded', 'false'));
      if (pop && !open) { pop.classList.remove('hidden'); mb.setAttribute('aria-expanded', 'true'); }
      e.stopPropagation();
      return;
    }
    const cs = e.target.closest('[data-cfset]');
    if (cs) {
      const [tid, host] = String(cs.dataset.cfset).split('|');
      cs.disabled = true;
      try {
        const r = await api(`/api/cf/tunnels/${tid}/ingress/service`, { method: 'POST', body: { hostname: host, service: 'http://127.0.0.1:8080' } });
        toast(`${host} 已改为 ${r.service}${r.before ? '（原 ' + r.before + '）' : ''}`, 'ok');
        await loadCfIngress(true);
        render();
      } catch (err) {
        cs.disabled = false;
        toast('改失败：' + err.message, 'err');
      }
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const card = b.closest('[data-id]');
    const pop = b.closest('.menu-pop');
    if (pop) { pop.classList.add('hidden'); const tg = card && card.querySelector('[data-menu]'); if (tg) tg.setAttribute('aria-expanded', 'false'); }
    act(card, b.dataset.act);
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('.menu')) return;
    document.querySelectorAll('#tunnelList .menu-pop').forEach((x) => x.classList.add('hidden'));
    document.querySelectorAll('#tunnelList [data-menu]').forEach((x) => x.setAttribute('aria-expanded', 'false'));
  });

  refresh();
  loadCfIngress().then(() => render()).catch(() => {});
  focusExit();
  cfpEvery(5000, () => refresh(false));
  loadExitStats();
  cfpEvery(30000, () => loadExitStats());
  if ($('#btnExitStats')) $('#btnExitStats').addEventListener('click', () => loadExitStats().catch((e) => toast(e.message, 'err')));
  if ($('#exitStatsHours')) $('#exitStatsHours').addEventListener('change', () => loadExitStats().catch((e) => toast(e.message, 'err')));
}
// 概览把它改成动态注入后，DOMContentLoaded 可能已经过去 —— 两种时序都兜住。
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else setTimeout(boot, 0);
})();
