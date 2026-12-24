/* 代理规则页 */
'use strict';
(function () {

let ST = null;
let rules = [];
let filterText = '';
let dirty = false;
let quickFilter = 'all';   // all | rate | unbound（表格上方分段筛选）
let selectedIdx = -1;      // 表格里选中的行（详情卡跟着它变）
let hitMap = {};           // 规则 id → 命中统计（/api/routes/stats）
let savedAt = '';          // 最近一次保存的 HH:MM
const openRules = new Set(); // 展开中的规则（默认全部收起）
const selectedRules = new Set(); // 批量操作勾选中的规则下标

function hitHours() {
  const sel = $('#hitHours');
  const v = Number(sel && sel.value);
  return v || 6;
}

const NEW_RULE = () => ({
  id: '', name: '', enabled: true, tunnelId: '', host: '', path: '/', matchMethod: '',
  ipAllow: '', strip: true, upstream: '', backupUpstream: '', lbTryDuration: 0, lbPolicy: 'round_robin',
  headersReq: '', headersRes: '', timeoutSec: 0, basicAuth: { user: '', hash: '' },
  rateLimit: { enabled: false, rps: 10, burst: 20 }, rewrite: { from: '', to: '' }, note: '',
});

const scopeList = () => rules;   // 不再按作用域过滤：一条域名就是一行，全部平铺

/** 上游 TCP 健康（服务端每 60s 探一次） */
function upHealth(url) {
  const list = (ST.runtime && ST.runtime.upstreams) || [];
  const t = String(url || '');
  if (!t) return null;
  return list.find((x) => t.startsWith(x.url)) || null;
}

function upDot(url) {
  const h = upHealth(url);
  if (!h) return '<span class="dot" title="还没探测" style="margin-left:6px"></span>';
  return `<span class="dot ${h.ok ? 'ok' : 'err'}" title="${h.ok ? 'TCP 通 · ' + h.ms + 'ms' : '不通：' + esc(h.error || '')}" style="margin-left:6px"></span>`;
}

// 出口：优先用规则自己绑定的隧道；没绑就按公网域名反查是哪条隧道的入口（真实流量路径）
function exitInfoOf(r) {
  const list = (ST && ST.state && ST.state.tunnels) || [];
  if (r.tunnelId) {
    const t = list.find((x) => x.id === r.tunnelId);
    if (t) return { id: t.id, name: t.name, bound: true };
  }
  const host = String(r.host || '').trim().toLowerCase();
  if (host) {
    // 主域名之外，还要认 ingress 里的额外入口（面板隧道同时管着 grafana.jianghugs.shop）
    const t2 = list.find((x) => {
      const main = String(x.publicHostname || '').trim().toLowerCase();
      if (main && main === host) return true;
      return (Array.isArray(x.extraHostnames) ? x.extraHostnames : []).some((h) => String(h || '').trim().toLowerCase() === host);
    });
    if (t2) return { id: t2.id, name: t2.name, bound: false };
  }
  return null;
}

function ruleHtml(r, i) {
  // v6：一行一条规则（表格）。序号 = 优先级（rules 数组下标 + 1）；
  // 展开的编辑区是紧跟其后的 <tr class="rule-b">，两行用同一个 data-i 对上。
  const auth = r.basicAuth || {};
  const off = r.enabled === false;
  const openKey = r.id || ('i' + i);
  const open = openRules.has(openKey);
  const isInner = /^(127\.0\.0\.1|localhost|::1)$/i.test(String(r.host || '').trim());
  const openUrl = r.host && !isInner ? `https://${r.host}` : '';
  const rl = r.rateLimit || {};
  const lim = rl.enabled ? `<span class="lim">${esc(rl.rps || 0)}/s</span>` : '<span class="muted">—</span>';
  const stTag = off
    ? '<span class="tag warn" title="这条规则已停用，访客不会命中，但它还留在列表里">已停用</span>'
    : '<span class="st-on">启用</span>';
  return `<tr class="rule${off ? ' off' : ''}${open ? ' open' : ''}${isInner ? ' rule-inner' : ''}${selectedIdx === i ? ' cur' : ''}" data-i="${i}">
    <td class="rl-idx"><label class="sel" title="勾选这条规则，配合上方批量操作"><input class="chk ruleSel" type="checkbox" data-sel="${i}" ${selectedRules.has(i) ? 'checked' : ''} /></label><span class="n" title="优先级：越靠上越先匹配">${i + 1}</span></td>
    <td class="rl-hp">${r.host ? `<span class="badge-host" title="只对 ${esc(r.host)} 生效">${esc(r.host)}</span>` : '<span class="tag mono" title="不绑域名：匹配任意 Host（Prometheus 抓 /metrics 就靠这条）">*</span>'}</td>
    <td class="rl-name"><input data-k="name" value="${esc(r.name || '')}" placeholder="备注名（可留空）" title="${esc(r.name || '')}" aria-label="规则名称" /></td>
    <td class="rl-up"><span class="mono">${esc(r.upstream || '未填上游')}</span>${upDot(r.upstream)}</td>
    <td class="rl-lim">${lim}</td>
    <td class="rl-st">${stTag}${isInner ? ' <span class="tag mono" title="内部用途，删了 Prometheus 会抓不到指标">内部</span>' : ''}<span class="tag mono hits hidden" data-hits="${esc(r.id || '')}" title="最近访问日志里命中这条规则的次数（含 p95 耗时）"></span></td>
    <td class="rl-act"><div class="rl-acts">
      <button class="sm ghost rule-tg" data-act="tg" aria-expanded="${open ? 'true' : 'false'}" title="展开 / 收起这条规则的详细设置">${open ? '▾' : '▸'}</button>
      ${openUrl ? `<a class="sm ghost" href="${esc(openUrl)}" target="_blank" rel="noopener" title="在新标签打开 ${esc(r.host)}">打开 ↗</a>` : '<span class="sm ghost ph-invis" aria-hidden="true">打开 ↗</span>'}
      <div class="menu">
        <button class="sm ghost" data-menu="1" aria-haspopup="true" aria-expanded="false" title="测上游 / 复制 / 导出">操作 ⋯</button>
        <div class="menu-pop hidden">
          <button type="button" data-act="test">测上游连通性</button>
          <button type="button" data-act="dup">复制这条规则</button>
          <button type="button" data-act="exp">导出这条规则</button>
          <button type="button" data-act="scope1">换出口 ⋯</button>
          <button type="button" data-act="toggle">${r.enabled !== false ? '禁用这条规则' : '启用这条规则'}</button>
        </div>
      </div>
      <button class="sm danger" data-act="del" title="删除">删</button>
    </div></td>
  </tr>
  <tr class="rule-b" data-i="${i}"><td colspan="7"><div class="rule-b-in">
      <div class="form-grid">
        <div class="field"><label>域名</label><input data-k="host" value="${esc(r.host || '')}" placeholder="app.example.com（必填；留空只给 Prometheus 那类内部抓取用）" /></div>
        <div class="field"><label>上游</label><input data-k="upstream" value="${esc(r.upstream || '')}" placeholder="http://127.0.0.1:8080" /></div>
        <div class="field"><label>所属出口</label><div class="mono" style="padding:8px 0;font-size:var(--fs-sm)">${r.tunnelId ? esc(((ST.state.tunnels || []).find((x) => x.id === r.tunnelId) || {}).name || '（出口已删除）') : '全局（所有出口都生效）'}</div><div class="muted" style="font-size:var(--fs-2xs)">换出口用行尾「操作 ⋯ → 换出口」</div></div>
      </div>
      <details>
        <summary>高级：认证 / IP 白名单 / 方法 / 超时 / 头 / 负载均衡</summary>
        <div class="form-grid" style="margin-top:10px">
          <div class="field"><label>基础认证用户名</label><input data-k="authUser" value="${esc(auth.user || '')}" placeholder="留空不开启" /></div>
          <div class="field"><label>基础认证密码 ${auth.hash ? '（已设置，留空不改）' : ''}</label><input data-k="authPass" type="password" placeholder="${auth.hash ? '••••••' : '设置密码'}" autocomplete="off" /></div>
          <div class="field"><label>来源 IP 白名单</label><input data-k="ipAllow" value="${esc(r.ipAllow || '')}" placeholder="192.168.1.0/24, 10.0.0.1" /></div>
          <div class="field"><label>方法限制</label><input data-k="matchMethod" value="${esc(r.matchMethod || '')}" placeholder="GET,POST（留空不限）" /></div>
          <div class="field"><label>超时（秒）</label><input data-k="timeoutSec" value="${esc(r.timeoutSec || 0)}" /></div>
          <div class="field"><label class="inline"><input class="chk" type="checkbox" data-k="rlOn" ${(r.rateLimit && r.rateLimit.enabled) ? 'checked' : ''} /> 规则级限流（需带 rate_limit 模块的 Caddy）</label></div>
          <div class="field"><label>每秒请求上限 rps</label><input data-k="rlRps" value="${esc((r.rateLimit && r.rateLimit.rps) || 10)}" /></div>
          <div class="field"><label>突发 burst（暂存，Caddy 插件不生效）</label><input data-k="rlBurst" value="${esc((r.rateLimit && r.rateLimit.burst) || 20)}" /></div>
          <div class="field"><label>备用上游</label><input data-k="backupUpstream" value="${esc(r.backupUpstream || '')}" placeholder="主上游挂了自动切这里" /></div>
          <div class="field"><label class="inline"><input class="chk" type="checkbox" data-k="insecureTls" ${r.insecureSkipVerify ? 'checked' : ''} /> 上游是自签证书（跳过证书校验）</label></div>
          <div class="field"><label>负载均衡策略</label>
            <select data-k="lbPolicy">
              ${['round_robin', 'random', 'first', 'least_conn', 'ip_hash', 'uri_hash', 'header', 'cookie'].map((x) => `<option value="${x}" ${r.lbPolicy === x ? 'selected' : ''}>${x}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label>重试时长（秒）</label><input data-k="lbTryDuration" value="${esc(r.lbTryDuration || 0)}" /></div>
        </div>
        <div class="form-grid" style="margin-top:10px">
          <div class="field"><label>请求头（每行 Name: Value）</label><textarea data-k="headersReq" placeholder="X-From-Panel: yes">${esc(r.headersReq || '')}</textarea></div>
          <div class="field"><label>响应头（每行 Name: Value）</label><textarea data-k="headersRes" placeholder="X-Robots-Tag: noindex">${esc(r.headersRes || '')}</textarea></div>
        </div>
        <div class="form-grid" style="margin-top:10px">
          <div class="field"><label>备注</label><input data-k="note" value="${esc(r.note || '')}" /></div>
          <div class="field"><label>路径重写 from（前缀）</label><input data-k="rwFrom" value="${esc((r.rewrite && r.rewrite.from) || '')}" placeholder="/api/v1（留空不重写）" /></div>
          <div class="field"><label>路径重写 to（替换成）</label><input data-k="rwTo" value="${esc((r.rewrite && r.rewrite.to) || '')}" placeholder="/v2" /></div>
          <div class="field"><label class="inline"><input class="chk" type="checkbox" data-k="strip" ${r.strip ? 'checked' : ''} /> 转发时去掉路径前缀（与重写二选一）</label></div>
          <div class="field"><label class="inline"><input class="chk" type="checkbox" data-k="enabled" ${r.enabled !== false ? 'checked' : ''} /> 启用这条规则</label></div>
        </div>
      </details>
      <div class="hint probe hidden"></div>
    </div></td></tr>`;
}

// 最近 1 小时（实际上是「当前访问日志窗口」）每条规则命中次数 + p95
(function initHitHours() {
  document.addEventListener('DOMContentLoaded', () => {
    const sel = $('#hitHours');
    if (!sel) return;
    const saved = localStorage.getItem('cfp-hit-hours');
    if (saved) sel.value = saved;
    sel.addEventListener('change', () => {
      localStorage.setItem('cfp-hit-hours', sel.value);
      loadHits();
    });
  });
})();

async function loadHits() {
  try {
    const d = await api(`/api/routes/stats?limit=4000&hours=${hitHours()}`);
    const by = {};
    (d.routes || []).forEach((r) => { if (r.id) by[r.id] = r; });
    hitMap = by;
    document.querySelectorAll('#ruleList [data-hits]').forEach((el) => {
      const id = el.getAttribute('data-hits');
      const v = by[id];
      if (!v || !v.count) { el.classList.add('hidden'); el.textContent = ''; return; }
      const bad = (v.s5 || 0) + (v.s4 || 0);
      el.textContent = `命中 ${v.count}${bad ? ` · 错 ${bad}` : ''} · p95 ${v.p95 || 0}ms`;
      el.className = `tag mono hits ${bad ? 'warn' : 'ok'}`;
      el.classList.remove('hidden');
    });
    paintDetailHits();
  } catch (_) { /* 统计拿不到就不显示，不影响规则编辑 */ }
}

function matchFilter(r) {
  if (quickFilter === 'rate' && !(r.rateLimit && r.rateLimit.enabled)) return false;
  if (quickFilter === 'unbound' && exitInfoOf(r)) return false;
  const q = filterText.trim().toLowerCase();
  if (!q) return true;
  const hay = [r.name, r.path, r.upstream, r.host, r.note, (r.backupUpstream || '')].join(' ').toLowerCase();
  return hay.includes(q);
}

// 按出口把映射分组：组头写隧道名 + 条数 + 运行状态，组内是它管的域名。
// 顺序跟「隧道出口」页一致；认不出出口的统一进最后一组「未绑定隧道」。
function groupOf(list) {
  const tl = (ST && ST.state && ST.state.tunnels) || [];
  const rt = (ST && ST.runtime && ST.runtime.tunnels) || [];
  const groups = tl.map((t) => {
    const r0 = rt.find((x) => x.id === t.id) || {};
    return { key: t.id, name: t.name, status: r0.status || '', items: [] };
  });
  const unb = { key: '__unbound__', name: '未绑定隧道', status: '', unbound: true, items: [] };
  list.forEach((it) => {
    const ei = exitInfoOf(it.r);
    const g = (ei && groups.find((x) => x.key === ei.id)) || unb;
    g.items.push(it);
  });
  const out = groups.filter((g) => g.items.length);
  if (unb.items.length) out.push(unb);
  return out;
}

function selectRule(i) {
  if (!(i >= 0 && i < rules.length)) return;
  selectedIdx = i;
  $$('#ruleList .rule').forEach((row) => row.classList.toggle('cur', parseInt(row.dataset.i, 10) === i));
  renderDetail();
}

function paintDetailHits() {
  const el = $('#ruleDetailHits');
  if (!el) return;
  const r = rules[selectedIdx];
  const v = r && hitMap[r.id];
  if (!v || !v.count) { el.textContent = '—'; return; }
  const bad = (v.s5 || 0) + (v.s4 || 0);
  el.textContent = `命中 ${v.count} 次${bad ? ` · 错误 ${bad}` : ''} · p95 ${v.p95 || 0}ms`;
}

// 选中行详情卡：点表格一行（或 ?focus 定位）时跟着变
function renderDetail() {
  const box = $('#ruleDetailBody');
  const title = $('#ruleDetailTitle');
  const sub = $('#ruleDetailSub');
  if (!box || !title) return;
  if (selectedIdx < 0 || selectedIdx >= rules.length) {
    title.textContent = '选中行';
    if (sub) sub.textContent = '点表格里的一行查看这条规则的详情';
    box.innerHTML = '<div class="empty">点表格里的一行查看这条规则的详情</div>';
    return;
  }
  const r = rules[selectedIdx];
  const host = String(r.host || '').trim() || '*';
  const ei = exitInfoOf(r);
  const rl = r.rateLimit || {};
  title.textContent = `第 ${selectedIdx + 1} 条 · ${host}`;
  if (sub) sub.textContent = '选中行 · 点「编辑」展开完整设置';
  box.innerHTML = `
    <div class="kv"><span>规则 ID</span><b>${esc(r.id || '（保存后生成）')}</b></div>
    <div class="kv"><span>Caddy 匹配</span><b>host=${esc(host)} · path=/</b></div>
    <div class="kv"><span>上游</span><b>${esc(r.upstream || '未填')}</b></div>
    <div class="kv"><span>限流</span><b>${rl.enabled ? `${esc(rl.rps || 0)} 次/秒` : '未开启'}</b></div>
    <div class="kv"><span>所属出口</span><b>${!ei ? '全局（所有出口）' : (ei.bound ? esc(ei.name) + '（已绑定）' : '全局（按域名归到 ' + esc(ei.name) + '）')}</b></div>
    <div class="kv"><span>状态</span><b>${r.enabled === false ? '已停用' : '启用'}</b></div>
    <div class="kv"><span>最近 ${hitHours()} 小时</span><b id="ruleDetailHits">—</b></div>`;
  paintDetailHits();
}

function render() {
  const shown = [];
  let total = 0;
  rules.forEach((r, i) => {
    total += 1;
    if (matchFilter(r)) shown.push({ r, i });
  });
  const groups = shown.length ? groupOf(shown) : [];
  // 分段筛选的计数（全部 / 带限流 / 未绑定隧道）
  const segN = {
    all: rules.length,
    rate: rules.filter((r) => r.rateLimit && r.rateLimit.enabled).length,
    unbound: rules.filter((r) => !exitInfoOf(r)).length,
  };
  $$('#ruleSeg [data-seg]').forEach((b) => {
    b.classList.toggle('on', b.dataset.seg === quickFilter);
    const n = b.querySelector('b');
    if (n) n.textContent = String(segN[b.dataset.seg] || 0);
  });
  if (selectedIdx >= rules.length) selectedIdx = rules.length - 1;
  if (selectedIdx < 0 && rules.length) selectedIdx = 0;
  let focusAt = -1;
  if (stickyFocus) {
    const at = rules.findIndex((r) => r.id === stickyFocus);
    if (at >= 0) { focusAt = at; selectedIdx = at; } else stickyFocus = '';   // 规则被删了或换了作用域
  }
  $('#ruleList').innerHTML = shown.length
    ? `<table class="rt rl-table"><thead><tr>
        <th class="rl-idx" title="优先级：越靠上越先匹配">#</th>
        <th>域名 / 路径</th><th>名称</th><th>上游</th><th>限流</th><th>状态</th><th><span class="sr-only">操作</span></th>
      </tr></thead>`
      + groups.map((g) => {
        const stTag = g.unbound
          ? '<span class="muted grp-note">按域名直接匹配，从任一出口进来的请求都生效</span>'
          : (g.status === 'running'
            ? '<span class="tag ok">运行中</span>'
            : `<span class="tag warn">${g.status === 'stopped' ? '未启动' : esc(g.status || '未知')}</span>`);
        // 组是按「绑定出口 → 没有就按域名反查」分的；没绑定 tunnelId 的规则其实是全局的，
        // 只在组头写个隧道名会让人以为规则只属于那条隧道 → 这里把真实归属说清楚。
        let grpNote = '';
        if (!g.unbound) {
          const boundN = g.items.filter((it) => it.r.tunnelId === g.key).length;
          const inferN = g.items.length - boundN;
          if (inferN && !boundN) grpNote = '<span class="muted grp-note" title="规则的 tunnelId 为空：对所有出口都生效；这里只是按域名归到该隧道下">按域名归属 · 规则本身是全局的</span>';
          else if (inferN) grpNote = `<span class="muted grp-note">${boundN} 条绑定此出口 · ${inferN} 条按域名归属（全局）</span>`;
        }
        return `<tbody class="grp"><tr class="grp-h"><td colspan="7"><b>${esc(g.name)}</b><span class="muted">${g.items.length} 条</span>${stTag}${grpNote}</td></tr>`
          + g.items.map((it) => ruleHtml(it.r, it.i)).join('') + '</tbody>';
      }).join('')
      + '</table>'
    : (total
      ? `<div class="empty"><span class="big">🔍</span>没有匹配${filterText.trim() ? `「${esc(filterText)}」` : ''}的规则（共 ${total} 条）</div>`
      : `<div class="empty"><span class="big">⌘</span>还没有映射，点右上角「＋ 新建规则」加一个</div>`);
  if (focusAt >= 0) {
    const el = document.querySelector(`#ruleList .rule[data-i="${focusAt}"]`);
    if (el) el.setAttribute('data-focused', '1');
  }
  $('#scopeTag').textContent = `共 ${rules.length} 条映射` + (rules.length ? ` · 启用 ${rules.filter((r) => r.enabled !== false).length} 条` : '');
  renderWarns();
  renderDetail();
  loadHits();
  syncBatchBar();
}

// ?focus=<规则id>：从「按规则看流量」点过来时，切到该规则所在作用域、滚过去、闪一下
let focusId = '';
// 闪一下之后 5 秒轮询会把列表重绘一遍，data-focused 就丢了 —— 记住这条规则，
// 重绘时补回去，光标才不会「闪一下就没」。换作用域或手动点别的规则就清掉。
let stickyFocus = '';
function focusRule() {
  if (!focusId) return;
  const idx = rules.findIndex((r) => r.id === focusId);
  if (idx < 0) { toast('这条规则已经不在了（可能刚被删掉）', 'warn'); focusId = ''; return; }
  // 不再有作用域切换：这条规则一定在列表里
  const el = document.querySelector(`#ruleList .rule[data-i="${idx}"]`);
  if (el) {
    selectRule(idx);
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.setAttribute('data-focused', '1');
    stickyFocus = focusId;
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1600);
  }
  focusId = '';
}

function renderWarns() {
  const scoped = scopeList();
  const out = [];
  // 只有「不绑域名 + 路径 /」才是真正的兜底：绑了域名的 / 只吃它自己那个域名，
  // 排在中间不影响别的域名（后端 guard 的 shadow 检测也是按 host+path 判的）。
  const isCatchAll = (r) => !String(r.host || '').trim() && (r.path || '').replace(/\/+$/, '') === '';
  const rootIdx = scoped.findIndex(isCatchAll);
  // 「一条路径 / 的规则都没有」才提示：多数部署每个域名各有一条绑定域名的 /，
  // 那种情况未匹配域名本来就该走面板 404，不该报警。
  const anyRootPath = scoped.some((r) => (r.path || '').replace(/\/+$/, '') === '');
  if (scoped.length && !anyRootPath) {
    out.push(`<div class="hint warn">没有匹配 <span class="mono">/</span> 的规则 —— 访问首页会返回面板自定义的 404。
      <button class="sm ghost" data-warn="addroot">一键加一条 / 规则</button></div>`);
  }
  if (rootIdx >= 0 && rootIdx !== scoped.length - 1) {
    out.push(`<div class="hint warn">有一条 <span class="mono">/</span> 规则不在最后 —— 它会把后面所有规则拦掉。
      <button class="sm ghost" data-warn="moveend">把这条移到最后</button></div>`);
  }
  const shadowed = ((ST.runtime.caddy || {}).shadowed || []).filter((s) => !!rules[s.index]);
  if (shadowed.length) {
    out.push(`<div class="hint err">${shadowed.length} 条规则被前面的规则挡住、永远不会生效：` +
      shadowed.map((s) => `<span class="mono">${esc(s.path)}</span>（${esc(s.reason)}）`).join('；') + '</div>');
  }
  const skipped = ((ST.runtime.caddy || {}).skipped || []);
  if (skipped.length) {
    out.push(`<div class="hint err">${skipped.length} 条规则没生效：` +
      skipped.map((s) => `${esc(s.name || s.path)}（${esc(s.reason)}）`).join('；') + '</div>');
  }
  $('#warns').innerHTML = out.join('');
}

function selectedIndexes() {
  return [...selectedRules].filter((i) => i >= 0 && i < rules.length).sort((a, b) => a - b);
}

function syncBatchBar() {
  const bar = $('#batchBar');
  if (!bar) return;
  const n = selectedIndexes().length;
  const all = $('#batchAll');
  if (all) all.checked = n > 0 && n === rules.length;
  const num = $('#batchN');
  if (num) num.textContent = n;
  bar.classList.toggle('hidden', n === 0);
}

function markDirty() {
  dirty = true;
  if (window.__cfpSetUnsaved) window.__cfpSetUnsaved('rules', true);
  $('#rulesDirty').classList.remove('hidden');
}

function paintSaved() {
  const el = $('#rulesSaved');
  if (el) el.textContent = savedAt ? ('最近保存 ' + savedAt) : '';
}

function collectRule(el, i) {
  // v6 表格：主行（.rule）只放名称输入框，其余字段在紧跟着的展开行（.rule-b）里
  const b = (el.nextElementSibling && el.nextElementSibling.classList.contains('rule-b')) ? el.nextElementSibling : null;
  const node = (k) => el.querySelector('[data-k="' + k + '"]') || (b ? b.querySelector('[data-k="' + k + '"]') : null);
  const g = (k) => { const n = node(k); return n ? n.value : ''; };
  const chk = (k) => { const n = node(k); return n ? n.checked : false; };
  const r = rules[i] || NEW_RULE();
  const pass = g('authPass');
  return {
    ...r,
    name: g('name').trim(), path: '/', upstream: g('upstream').trim(), host: g('host').trim(),
    tunnelId: g('tunnelId'), matchMethod: g('matchMethod').trim(), ipAllow: g('ipAllow').trim(),
    timeoutSec: Number(g('timeoutSec')) || 0, backupUpstream: g('backupUpstream').trim(),
    insecureSkipVerify: chk('insecureTls'),
    lbPolicy: g('lbPolicy'), lbTryDuration: Number(g('lbTryDuration')) || 0,
    headersReq: g('headersReq'), headersRes: g('headersRes'), note: g('note').trim(),
    strip: chk('strip'), enabled: chk('enabled'),
    basicAuth: { user: g('authUser').trim(), hash: (r.basicAuth && r.basicAuth.hash) || '', password: pass || undefined },
    rateLimit: { enabled: chk('rlOn'), rps: Number(g('rlRps')) || 0, burst: Number(g('rlBurst')) || 0 },
    rewrite: { from: g('rwFrom').trim(), to: g('rwTo').trim() },
  };
}

function syncFromDom() {
  $$('#ruleList .rule').forEach((el) => {
    const i = parseInt(el.dataset.i, 10);
    if (!isNaN(i) && rules[i]) rules[i] = collectRule(el, i);
  });
}

async function save(force) {
  syncFromDom();
  try {
    $('#btnSave').disabled = true;
    let d;
    try {
      d = await api('/api/routes', { method: 'POST', body: force ? { routes: rules, force: true } : { routes: rules } });
    } catch (e) {
      // 护栏拦截：把「哪条规则会收不到流量」讲清楚，确认后带 force 再提交
      if (e.status === 409 && e.payload && e.payload.code === 'GUARD') {
        const list = (e.payload.issues || []).map((x, i) => `${i + 1}. ${x.reason}`).join('\n');
        if (!confirm(`这些规则有问题：\n\n${list}\n\n仍然要保存吗？（错的规则会收不到流量）`)) {
          toast('已取消保存', 'warn');
          return;
        }
        return save(true);
      }
      throw e;
    }
    rules = d.routes;
    dirty = false;
    if (window.__cfpSetUnsaved) window.__cfpSetUnsaved('rules', false);
    $('#rulesDirty').classList.add('hidden');
    savedAt = new Date().toTimeString().slice(0, 5);
    paintSaved();
    toast(`已保存 ${rules.length} 条规则` + (d.caddy && d.caddy.ok ? '' : '（Caddy 下发失败，看日志）'), d.caddy && d.caddy.ok ? 'ok' : 'err');
    await refresh(true);
  } catch (e) {
    toast('保存失败：' + e.message, 'err');
  } finally {
    $('#btnSave').disabled = false;
  }
}

function isEditingRules() {
  const a = document.activeElement;
  return !!(a && a.closest && a.closest('#ruleList'));
}

async function refresh(force) {
  try {
    ST = await loadState(force);
    paintHealth(ST);
    // 有未保存改动、或者光标还在规则表单里 —— 绝对不能重画，否则正在输入的整条规则会被服务器旧值顶掉
    if (dirty || isEditingRules()) {
      renderWarns();
      return;
    }
    rules = (ST.state.routes || []).map((r) => ({ ...r }));
    render();
  } catch (e) {
    toast('读取失败：' + e.message, 'err');
  }
}

function addRule(tpl) {
  syncFromDom();
  const r = { ...NEW_RULE(), id: 'r' + Math.random().toString(36).slice(2, 8) };
  if (tpl) {
    Object.assign(r, { name: tpl.name, path: tpl.path, upstream: tpl.upstream, strip: tpl.strip !== false, timeoutSec: tpl.timeoutSec || 0 });
    if (tpl.sensitive) r.note = '这条会暴露数据库/终端，建议设置基础认证或来源 IP 白名单';
  }
  rules.push(r);
  openRules.add(r.id);
  selectedIdx = rules.length - 1;
  markDirty();
  render();
  const el = $('#ruleList .rule[data-i="' + (rules.length - 1) + '"]');
  if (el) {
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center' });
    const inp = el.querySelector('[data-k="name"]');
    if (inp) inp.focus();
  }
  if (tpl && tpl.sensitive) toast('已添加。这条会暴露敏感服务，记得填认证或 IP 白名单', 'ok');
}

document.addEventListener('DOMContentLoaded', () => {
  $('#ruleFilter').addEventListener('input', (e) => { filterText = e.target.value; render(); });

  // 表格上方的分段筛选：全部 / 带限流 / 未绑定隧道
  const seg = $('#ruleSeg');
  if (seg) seg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-seg]');
    if (!b) return;
    quickFilter = b.dataset.seg;
    render();
  });

  // 模板下拉已随「＋ 添加规则」一起撤掉（模板都是路径类的，现在的模型是一条域名对一条）
  // 入口统一收在「＋ 添加域名」里：手动加一条没有 DNS 的域名只会得到打不开的配置
  $('#btnSave').addEventListener('click', save);

  // 批量操作：只改内存里的 rules，标脏后由「保存规则」统一落盘
  const batchBar = $('#batchBar');
  if (batchBar) {
    const allBox = $('#batchAll');
    if (allBox) allBox.addEventListener('change', () => {
      selectedRules.clear();
      if (allBox.checked) rules.forEach((r) => selectedRules.add(rules.indexOf(r)));
      syncBatchBar();
      render();
    });
    batchBar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-batch]');
      if (!b) return;
      const act = b.dataset.batch;
      if (act === 'clear') { selectedRules.clear(); render(); return; }
      const idxs = selectedIndexes();
      if (!idxs.length) { toast('先勾选要操作的规则', 'warn'); return; }
      syncFromDom();
      if (act === 'enable') idxs.forEach((i) => { rules[i].enabled = true; });
      else if (act === 'disable') idxs.forEach((i) => { rules[i].enabled = false; });
      else if (act === 'del') {
        if (!confirm('删除选中的 ' + idxs.length + ' 条规则？')) return;
        idxs.reverse().forEach((i) => { if (rules[i] && rules[i].id) openRules.delete(rules[i].id); rules.splice(i, 1); });
        selectedRules.clear();
        markDirty(); render();
        return;
      }
      else if (act === 'upstream') {
        const cur = rules[idxs[0]] ? (rules[idxs[0]].upstream || '') : '';
        const v = prompt('把这 ' + idxs.length + ' 条规则的上游改成（http://...）：', cur);
        if (v === null) return;
        if (!/^https?:\/\//.test(v.trim())) { toast('上游要 http:// 或 https:// 开头', 'warn'); return; }
        idxs.forEach((i) => { rules[i].upstream = v.trim(); });
      }
      else if (act === 'scope') {
        const tun = (ST && ST.state.tunnels) || [];
        const opts = tun.map((t) => t.name).join('、');
        const v = prompt('换到哪个出口？留空 = 全局。可选：' + (opts || '（没有命名隧道）'), '');
        if (v === null) return;
        const tid = tun.find((t) => t.name === v.trim() || t.id === v.trim());
        if (v.trim() && !tid) { toast('没找到这个出口，可填：' + (opts || '无') + '，或留空转全局', 'warn'); return; }
        idxs.forEach((i) => { rules[i].tunnelId = tid ? tid.id : ''; });
        toast('已改作用域，记得点保存生效', 'ok');
      }
      selectedRules.clear();
      markDirty();
      render();
    });
  }
  // v6 表格：编辑区（.rule-b）是主行（.rule）的下一行兄弟，两处输入都归同一条规则
  const rowOf = (t) => {
    if (!t || !t.closest) return null;
    const r0 = t.closest('.rule');
    if (r0) return r0;
    const b0 = t.closest('.rule-b');
    return b0 ? b0.previousElementSibling : null;
  };
  $('#ruleList').addEventListener('input', (e) => {
    const row = rowOf(e.target);
    if (!row) return;
    markDirty();
    const ri = parseInt(row.dataset.i, 10);
    if (ri !== selectedIdx) selectRule(ri);
  });
  $('#ruleList').addEventListener('change', (e) => {
    const el = rowOf(e.target);
    if (!el) return;
    if (e.target.dataset.k === 'tunnelId') {
      const i = parseInt(el.dataset.i, 10);
      rules[i] = collectRule(el, i);
      markDirty();
      render();
      toast('作用域已改，记得保存', 'ok');
      return;
    }
    markDirty();
  });

  // 顺序不再影响路由（一条域名只对应一个服务，不会互相遮挡），所以拖动排序与上下移都撤掉了

  function toggleRule(card, force) {
    if (!card) return;
    const i = parseInt(card.dataset.i, 10);
    const r = rules[i];
    const key = (r && r.id) || ('i' + i);
    const isOpen = typeof force === 'boolean' ? force : !card.classList.contains('open');
    card.classList.toggle('open', isOpen);
    if (isOpen) openRules.add(key); else openRules.delete(key);
    const tg = card.querySelector('[data-act="tg"]');
    if (tg) {
      tg.textContent = isOpen ? '▾' : '▸';
      tg.setAttribute('aria-expanded', String(isOpen));
    }
  }

  $('#ruleList').addEventListener('click', async (e) => {
    const selBox = e.target.closest('.ruleSel');
    if (selBox) {
      const si = parseInt(selBox.dataset.sel, 10);
      if (selBox.checked) selectedRules.add(si); else selectedRules.delete(si);
      syncBatchBar();
      return;
    }
    const mb = e.target.closest('[data-menu]');
    if (mb) {
      const pop = mb.parentNode.querySelector('.menu-pop');
      const open = !pop.classList.contains('hidden');
      pop.classList.toggle('hidden', open);
      mb.setAttribute('aria-expanded', String(!open));
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) {
      const row = e.target.closest('.rule');
      if (row && !e.target.closest('input,select,textarea,a,button,label,[data-menu]')) {
        selectRule(parseInt(row.dataset.i, 10));
      }
      return;
    }
    const card = b.closest('.rule');
    const i = parseInt(card.dataset.i, 10);
    const action = b.dataset.act;
    if (action === 'tg') {
      selectRule(i);
      toggleRule(card);
      return;
    }
    if (action === 'del') {
      if (rules[i] && rules[i].id) openRules.delete(rules[i].id);
      if (!confirm('删除这条规则？')) return;
      syncFromDom(); rules.splice(i, 1); markDirty(); render();
      return;
    }
    if (action === 'scope1') {
      const tun = (ST && ST.state.tunnels) || [];
      const opts = tun.map((x) => x.name).join('、');
      const cur = ((tun.find((x) => x.id === rules[i].tunnelId) || {}).name) || '';
      const v = prompt('换到哪个出口？留空 = 全局（所有出口都生效）。可选：' + (opts || '（没有命名隧道）'), cur);
      if (v === null) return;
      const tid = tun.find((x) => x.name === v.trim() || x.id === v.trim());
      if (v.trim() && !tid) { toast('没找到这个出口，可填：' + (opts || '无') + '，或留空转全局', 'warn'); return; }
      rules[i].tunnelId = tid ? tid.id : '';
      if (rules[i] && rules[i].id) openRules.delete(rules[i].id);
      markDirty(); render();
      toast('已换出口，记得点保存生效', 'ok');
      return;
    }
    if (action === 'dup') {
      syncFromDom();
      const src = rules[i];
      if (!src) return;
      const copy = {
        ...JSON.parse(JSON.stringify(src)),
        id: 'r' + Math.random().toString(36).slice(2, 8),
        name: (src.name || '规则') + ' 副本',
      };
      rules.splice(i + 1, 0, copy);
      markDirty(); render();
      toast('已复制到下面一条（记得点保存生效）', 'ok');
      return;
    }
    if (action === 'exp') {
      syncFromDom();
      const r = { ...rules[i], basicAuth: { user: (rules[i].basicAuth || {}).user || '', password: '' } };
      copyText(JSON.stringify(r, null, 2));
      return;
    }
    if (action === 'toggle') {
      syncFromDom();
      const r0 = rules[i];
      const next = rules.map((x, k) => (k === i ? { ...x, enabled: x.enabled === false } : x));
      try {
        await api('/api/routes', { method: 'POST', body: { routes: next } });
        const back = rules.map((x, k) => (k === i ? { ...x, enabled: r0.enabled !== false } : x));
        toast(next[i].enabled ? '已启用这条规则' : '已停用这条规则（访客不再命中）', 'ok', {
          label: '撤销',
          fn: async () => {
            try {
              await api('/api/routes', { method: 'POST', body: { routes: back } });
              toast('已恢复原来的状态', 'ok');
              await refresh(true);
            } catch (err) { toast('撤销失败：' + err.message, 'err'); }
          },
        });
        await refresh(true);
      } catch (err) {
        toast('没改成：' + err.message, 'err');
      }
      return;
    }
    if (action === 'test') {
      syncFromDom();
      const hint = card.querySelector('.probe');
      hint.classList.remove('hidden');
      hint.className = 'hint probe';
      hint.textContent = '测试中…';
      try {
        const d = await api('/api/rules/test', { method: 'POST', body: { upstream: rules[i].upstream } });
        hint.className = 'hint probe ' + (d.ok ? 'ok' : 'err');
        hint.textContent = d.ok ? `上游可用：TCP ${d.tcpMs}ms，HTTP ${d.status}（${d.totalMs}ms）` : `连不上：${d.error || '未知错误'}`;
      } catch (err) {
        hint.className = 'hint probe err';
        hint.textContent = '测试失败：' + err.message;
      }
    }
  });

  // 只要动过规则表单就标脏：轮询立刻停手，保存成功才清
  const ruleList = $('#ruleList');
  if (ruleList) {
    ['input', 'change'].forEach((ev) => ruleList.addEventListener(ev, () => {
      if (!dirty) markDirty();
    }));
  }

  $('#warns').addEventListener('click', (e) => {
    const b = e.target.closest('[data-warn]');
    if (!b) return;
    syncFromDom();
    if (b.dataset.warn === 'addroot') {
      rules.push({ ...NEW_RULE(), id: 'r' + Math.random().toString(36).slice(2, 8), name: '默认站', path: '/', upstream: 'http://127.0.0.1:8091' });
    } else if (b.dataset.warn === 'moveend') {
      const idx = rules.findIndex((r) => !String(r.host || '').trim() && (r.path || '').replace(/\/+$/, '') === '');
      if (idx < 0) return;
      rules.push(rules.splice(idx, 1)[0]);
    }
    markDirty(); render();
  });

  const moreBtn = $('#btnMore');
  if (moreBtn) {
    moreBtn.addEventListener('click', () => {
      const box = $('#moreBox');
      if (!box) return;
      const open = !box.classList.toggle('hidden');
      moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      moreBtn.textContent = open ? '更多 ▴' : '更多 ▾';
    });
  }
  $('#btnImport').addEventListener('click', () => {
    const box = $('#importBox');
    box.classList.toggle('hidden');
    $('#btnImport').setAttribute('aria-expanded', box.classList.contains('hidden') ? 'false' : 'true');
    if (!box.classList.contains('hidden')) $('#importText').focus();
  });
  $('#btnCancelImport').addEventListener('click', () => {
    $('#importBox').classList.add('hidden');
    $('#importText').value = '';
    $('#btnImport').setAttribute('aria-expanded', 'false');
  });
  $('#btnDoImport').addEventListener('click', () => {
    const t = $('#importText').value.trim();
    if (!t) return;
    try {
      const raw = JSON.parse(t);
      const arr = Array.isArray(raw) ? raw : [raw];
      syncFromDom();
      const dupes = [];
      let added = 0;
      for (const o of arr) {
        if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
        const host = String(o.host || '').trim();
        const pth = String(o.path || '/').trim() || '/';
        // 同一域名+路径、或同名，都算重复：静默叠加只会在保存后变成两条打架的规则
        const clash = rules.some((x) => (o.name && x.name === o.name)
          || (String(x.host || '').trim() === host && ((String(x.path || '/').trim()) || '/') === pth));
        if (clash) { dupes.push(o.name || host || '(未命名)'); continue; }
        rules.push({ ...NEW_RULE(), ...o, id: 'r' + Math.random().toString(36).slice(2, 8), tunnelId: o.tunnelId || '' });
        added += 1;
      }
      if (added) { markDirty(); render(); }
      $('#importText').value = '';
      $('#importBox').classList.add('hidden');
      $('#btnImport').setAttribute('aria-expanded', 'false');
      if (!added) toast('全是重复的，没有导入', 'warn');
      else if (dupes.length) toast('已导入，跳过了重复的', 'warn');
      else toast('已导入，记得保存', 'ok');
    } catch (e) { toast('JSON 解析失败：' + e.message, 'err'); }
  });

  $('#btnExportAll').addEventListener('click', () => {
    syncFromDom();
    const all = rules.map((r) => ({ ...r, basicAuth: { user: (r.basicAuth || {}).user || '', password: '' } }));
    copyText(JSON.stringify(all, null, 2));
  });

  $('#btnSim').addEventListener('click', () => { const c = $('#simCard'); if (c && c.scrollIntoView) c.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
  $('#btnSimRun').addEventListener('click', async () => {
    syncFromDom();
    try {
      const d = await api('/api/match', { method: 'POST', body: { path: '/', host: $('#simHost').value.trim(), method: $('#simMethod').value.trim() || 'GET' } });
      const m = d.rule || d.matched || null;   // /api/match 返回的命中规则在 d.rule 里
      $('#simOut').innerHTML = d.matched && m
        ? `<div class="hint ok">命中第 ${(d.ofIndex != null ? d.ofIndex + 1 : d.index)} 条：<b>${esc(m.name || m.path || '')}</b> → <span class="mono">${esc(m.upstream)}</span>${m.strip ? '（会去掉前缀）' : ''}${d.scope ? ` · ${esc(d.scope)}` : ''}</div>`
        : `<div class="hint warn">${esc(d.note || '没有命中任何规则，会返回 404')}</div>`;
    } catch (e) {
      $('#simOut').innerHTML = `<div class="hint err">${esc(e.message)}</div>`;
    }
  });

  // 选中行详情卡上的三个按钮：编辑 = 展开该行；复制 / 删除 = 触发同一行菜单里的对应动作
  const bindDetail = (id, kind) => {
    const btn = $(id);
    if (!btn) return;
    btn.addEventListener('click', () => {
      const row = $('#ruleList .rule[data-i="' + selectedIdx + '"]');
      if (!row) return;
      if (kind === 'edit') {
        toggleRule(row, true);
        if (row.scrollIntoView) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
        const inp = $('#ruleList .rule-b[data-i="' + selectedIdx + '"] [data-k="host"]');
        if (inp) { try { inp.focus(); } catch (_) {} }
        return;
      }
      const b = row.querySelector('[data-act="' + kind + '"]');
      if (b) b.click();
    });
  };
  bindDetail('#btnDetailEdit', 'edit');
  bindDetail('#btnDetailDup', 'dup');
  bindDetail('#btnDetailDel', 'del');
  paintSaved();

  // 从「按规则看流量」点过来时带着 ?focus=<规则id>，首屏渲染完就定位过去
  try { focusId = new URLSearchParams(location.search).get('focus') || ''; } catch { focusId = ''; }
  if (focusId) {
    refresh().then(() => focusRule()).catch(() => {});
    // 兜底：规则可能还在渲染，200ms 内再试一次
    setTimeout(() => focusRule(), 400);
  } else {
    refresh();
  }
  cfpEvery(5000, () => refresh(false));
});

})();

// ── 一键加域名（2026-12-07）──────────────────────────────────────
// 一次做完：建 DNS CNAME → 加隧道 ingress → 建代理规则 → 推 Caddy（后端原子完成）
const QD = { wrap: null, sub: null, up: null, tun: null, ins: null, err: null, prev: null, zoneSel: null, zone: '', busy: false };

function qdZoneFill(zones) {
  if (!QD.zoneSel) return;
  const list = (Array.isArray(zones) ? zones : []).filter((z) => z && z.name);
  if (!list.length) {
    QD.zoneSel.innerHTML = QD.zone ? '<option value="' + esc(QD.zone) + '">' + esc(QD.zone) + '</option>' : '';
    return;
  }
  const cur = QD.zone || (list[0] && list[0].name) || '';
  QD.zoneSel.innerHTML = list.map((z) => '<option value="' + esc(z.name) + '">' + esc(z.name) + '</option>').join('');
  QD.zoneSel.value = list.some((z) => z.name === cur) ? cur : list[0].name;
  QD.zone = QD.zoneSel.value || '';
}
function qdPreview() {
  if (!QD.prev) return;
  const sub = (QD.sub.value || '').trim().toLowerCase();
  const up = (QD.up.value || '').trim();
  if (!sub && !up) { QD.prev.innerHTML = '填子域名和上游，点创建会自动建 DNS、加入隧道、建好代理规则。'; return; }
  const host = QD.zone ? (sub + '.' + QD.zone) : sub;
  QD.prev.innerHTML = '将创建 <b class="mono">' + esc(host || '—') + '</b> → <span class="mono">' + esc(up || '—') + '</span>';
}
async function qdOpen() {
  if (!QD.wrap || QD.busy) return;
  QD.err.classList.add('hidden');
  QD.sub.value = ''; QD.up.value = ''; QD.ins.checked = false;
  const all = ((ST && ST.state && ST.state.tunnels) || []);
  const named = all.filter((t) => t.mode === 'named' && t.tokenTunnelId);
  QD.tun.innerHTML = named.length
    ? named.map((t) => '<option value="' + esc(t.id) + '">' + esc(t.name) + (t.publicHostname ? ' · ' + esc(t.publicHostname) : '') + '</option>').join('')
    : '<option value="">没有命名隧道</option>';
  QD.wrap.classList.remove('hidden');
  qdPreview();
  setTimeout(() => { try { QD.sub.focus(); } catch (e) {} }, 30);
  try {
    const d = await api('/api/domains/zone');
    qdZoneFill(d && d.zones);
    if (!QD.zone) QD.zone = (d && d.zone) || '';
    qdPreview();
  } catch (e) { /* 拿不到就让用户填完整域名 */ }
}
function qdClose() { if (QD.wrap) QD.wrap.classList.add('hidden'); }
async function qdGo() {
  if (QD.busy) return;
  const btn = $('#qdGo');
  QD.err.classList.add('hidden');
  let sub = (QD.sub.value || '').trim().toLowerCase();
  let hostname = '';
  // 直接粘贴完整域名（任何 zone 下的都行）→ 交给后端按后缀找 zone
  if (sub.indexOf('.') >= 0) { hostname = sub; sub = ''; }
  const body = {
    sub,
    hostname,
    zone: QD.zone || '',
    upstream: (QD.up.value || '').trim(),
    tunnelId: QD.tun.value,
    insecureSkipVerify: QD.ins.checked,
  };
  if (!sub && !hostname) { QD.err.textContent = '子域名不能为空'; QD.err.classList.remove('hidden'); return; }
  if (!body.upstream) { QD.err.textContent = '上游地址不能为空'; QD.err.classList.remove('hidden'); return; }
  QD.busy = true; btn.disabled = true; btn.textContent = '创建中…';
  try {
    const d = await api('/api/domains/quick', { method: 'POST', body });
    toast('已创建 ' + d.hostname);
    qdClose();
    if (dirty && !confirm('规则列表还有未保存的改动，重新加载会丢掉它们。继续？')) return;
    location.reload();
  } catch (e) {
    QD.err.textContent = e.message;
    QD.err.classList.remove('hidden');
  } finally {
    QD.busy = false; btn.disabled = false; btn.textContent = '创建';
  }
}
function qdInit() {
  QD.wrap = $('#qdModal'); QD.sub = $('#qdSub'); QD.up = $('#qdUp');
  QD.tun = $('#qdTun'); QD.ins = $('#qdInsecure'); QD.err = $('#qdErr');
  QD.prev = $('#qdPreview'); QD.zoneSel = $('#qdZone');
  if (!QD.wrap) return;
  const bind = (sel, fn) => { const el = $(sel); if (el) el.addEventListener('click', fn); };
  bind('#btnQuickDomain', qdOpen);
  bind('#qdClose', qdClose);
  bind('#qdCancel', qdClose);
  bind('#qdGo', qdGo);
  if (QD.sub) QD.sub.addEventListener('input', qdPreview);
  if (QD.up) QD.up.addEventListener('input', qdPreview);
  if (QD.zoneSel) QD.zoneSel.addEventListener('change', () => { QD.zone = QD.zoneSel.value || ''; qdPreview(); });
  QD.wrap.addEventListener('click', (e) => { if (e.target === QD.wrap) qdClose(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !QD.wrap.classList.contains('hidden')) qdClose();
  });
}
document.addEventListener('DOMContentLoaded', qdInit);
// 命令面板「新建规则」带 ?new=1 过来：直接把「添加域名」弹窗叫起来
document.addEventListener('DOMContentLoaded', () => {
  if (/[?&]new=1/.test(location.search)) setTimeout(() => qdOpen(), 300);
});
