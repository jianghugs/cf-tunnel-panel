/* cf-tunnel-panel · 公共前端工具（所有页面共用） */
'use strict';

/* ---------------- 浏览器端错误兜底（v0.29.148） ----------------
   页面里抛的异常以前只有用户自己看得见：服务端日志、审计、通知全干净，
   排查只能靠口述。这里统一上报到 /api/client-error，服务端脱敏后落
   data/logs/client-errors.log。自身必须绝对安全：任何异常都不许再抛出，
   额度用完（每分钟 5 条）就静默，绝不能让上报本身拖慢页面。 */
(function () {
  if (window.__cfpErrHooked) return;
  window.__cfpErrHooked = 1;
  const seen = new Set();
  let budget = 5;
  let resetAt = Date.now() + 60000;
  function report(message, source, stack) {
    try {
      const now = Date.now();
      if (now > resetAt) { budget = 5; resetAt = now + 60000; seen.clear(); }
      const key = String(message).slice(0, 120) + '|' + String(source || '').slice(0, 100);
      if (budget <= 0 || seen.has(key)) return;
      seen.add(key);
      budget -= 1;
      fetch('/api/client-error', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: String(message || ''),
          source: String(source || ''),
          stack: String(stack || ''),
          url: location.pathname + location.hash,
          code: document.documentElement.getAttribute('data-code') || '',
          ua: navigator.userAgent
        })
      }).catch(function () {});
    } catch (e) { /* 上报失败不再抛 */ }
  }
  window.addEventListener('error', function (e) {
    try {
      const t = e && e.target;
      if (t && t !== window && t.tagName) {
        report('资源加载失败：' + t.tagName.toLowerCase(), t.src || t.href || '', '');
        return;
      }
      report(e && e.message, ((e && e.filename) || '') + ':' + ((e && e.lineno) || 0), e && e.error && e.error.stack);
    } catch (x) { /* ignore */ }
  }, true);
  window.addEventListener('unhandledrejection', function (e) {
    try {
      const r = e && e.reason;
      report((r && (r.message || String(r))) || 'Promise 未捕获', '', r && r.stack);
    } catch (x) { /* ignore */ }
  });
})();

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------- HTTP ---------------- */
async function api(path, { method = 'GET', body, raw = false } = {}) {
  const opt = { method, headers: {} };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const r = await fetch(path, opt);
  if (raw) return r;
  const text = await r.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: r.ok, raw: text }; }
  if (!r.ok || (data && data.ok === false)) {
    const msg = (data && data.error) || `HTTP ${r.status}`;
    if (r.status === 403 && /只读/.test(msg)) showReadonly(msg);
    // 横向扩展：Caddy 会把请求轮流分给两台实例，轮到备份实例时写操作会被 409 拦住。
    // 备份实例随时会接管，所以提示后刷新一次即可（这次的改动需要重做一次）。
    if (r.status === 409 && data && data.code === 'STANDBY') {
      toast('这次请求落在备份实例上（只读），已自动刷新，请重新操作一次', 'warn', 6000);
      setTimeout(() => location.reload(), 900);
    }
    // 设置里要求管理员必须开二次验证，但还没开：写操作被拒，直接把人送到 TOTP 那一卡
    if (r.status === 403 && data && data.code === 'TOTP_SETUP') {
      toast(msg, 'warn', 9000);
      if (!/^\/settings/.test(location.pathname)) setTimeout(() => { location.href = '/settings#sec-totp'; }, 800);
    }
    const err = new Error(msg);
    err.status = r.status;
    err.payload = data;
    throw err;
  }
  return data;
}

const RO_KEY = 'cfp-readonly-notice';
function showReadonly(msg) {
  try { if (sessionStorage.getItem(RO_KEY)) return; sessionStorage.setItem(RO_KEY, '1'); } catch {}
  const bar = document.createElement('div');
  bar.className = 'hint warn robar';
  bar.setAttribute('role', 'status');
  bar.innerHTML = `<b>当前是只读账号</b>：能看所有页面，但改不了任何配置（${esc(msg)}）。要用管理员账号重新登录：<a href="/">点这里</a>`;
  document.body.prepend(bar);
  toast('只读账号不能修改配置', 'warn');
}

/* ---------------- Toast ---------------- */
function toast(msg, kind = '', action = null) {
  let box = $('#toast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toast';
    document.body.appendChild(box);
  }
  const el = document.createElement('div');
  el.className = 't ' + kind;
  el.textContent = t(msg);
  // 第三参给 {label, fn} 时就多一个按钮：误操作能当场撤回，不用再翻菜单
  if (action && action.label && typeof action.fn === 'function') {
    const b = document.createElement('button');
    b.className = 'sm ghost';
    b.style.marginLeft = '10px';
    b.textContent = action.label;
    b.addEventListener('click', () => {
      try { action.fn(); } finally { el.remove(); }
    });
    el.appendChild(b);
  }
  box.appendChild(el);
  const life = action ? 6000 : 2600;
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .2s'; }, life);
  setTimeout(() => el.remove(), life + 300);
}

/* ---------------- Ctrl+K 命令面板 ---------------- */
const CMDS = [
  { t: '概览', s: '总览 状态 图表', h: '/' },
  { t: '隧道出口', s: 'tunnels 出口 cloudflared 启停', h: '/' },
  { t: '代理规则', s: 'rules 规则 分流', h: '/rules' },
  { t: '工具箱', s: 'tools docker 分享 curl cloudflare', h: '/tools' },
  { t: '观测', s: 'observe 访问 日志 统计', h: '/observe' },
  { t: '监控', s: 'monitor 指标 告警 prometheus grafana', h: '/monitor' },
  { t: '设置', s: 'settings 维护 通知 备份 只读', h: '/settings' },
  // 动作：不是跳页面，选中就直接做（省掉「先跳过去再点按钮」）
  { t: '一键体检', s: '体检 自检 selfcheck 检查 排障', h: '/monitor#check', act: 'check' },
  { t: '重新预热边缘缓存', s: '预热 warm 缓存 cloudflare 资源', h: '', act: 'warm' },
  { t: '重启全部出口', s: '重启 restart 出口 隧道 cloudflared', h: '', act: 'restartTunnels' },
  // 概览页原来的「快捷动作」按钮，统一收进这里
  { t: '新建出口', s: '新建 出口 tunnels cloudflared 隧道', h: '/?newtunnel=1' },
  { t: '新建规则', s: '新建 规则 rules 分流', h: '/rules?new=1' },
  { t: '一次性分享链接', s: '一次性 分享 share tools', h: '/tools' },
  { t: '访问统计', s: '访问 统计 observe 日志', h: '/observe' },
  { t: '维护模式 / 备份', s: '维护 maintenance 备份 backup settings', h: '/settings' },
  // /metrics 只允许回环访问（浏览器经公网打开必 404），跳监控页看 Prometheus 状态与指标
  { t: 'Prometheus 指标', s: 'metrics prometheus 指标 抓取', h: '/monitor' },
];

/** 命令面板里的「动作项」：直接在面板里执行，不跳页面。返回一句提示。 */
async function runPaletteAction(act) {
  if (act === 'check') {
    // 体检结果要看得见，所以跳到监控页并自动展开/运行
    location.href = '/monitor#check';
    return '';
  }
  if (act === 'warm') {
    const r = await api('/api/cf/cache/warm', { method: 'POST', body: {} });
    return `已预热 ${(r && (r.total || (r.results || []).length)) || 0} 个资源（边缘缓存下一跳就是 HIT）`;
  }
  if (act.indexOf('restart:') === 0) {
    const id = act.slice(8);
    await api('/api/tunnels/' + encodeURIComponent(id) + '/restart', { method: 'POST', body: {} });
    return '已重启这个出口（域名不变）';
  }
  if (act === 'restartTunnels') {
    const d = await loadState(true);
    const ids = (d.state.tunnels || []).filter((t) => t.mode === 'named' && t.token).map((t) => t.id);
    if (!ids.length) return '没有可重启的命名隧道出口';
    for (const id of ids) await api('/api/tunnels/' + encodeURIComponent(id) + '/restart', { method: 'POST', body: {} });
    return `已重启 ${ids.length} 个出口`;
  }
  return '';
}

function paletteItems(extra) {
  const q = ($('#palQ') || {}).value;
  const kw = String(q || '').trim().toLowerCase();
  const all = CMDS.concat(extra || []);
  // 12 条装不下「页面 + 动作 + 出口 + 单出口重启」了，放宽到 24（列表本身可滚动）
  if (!kw) return all.slice(0, 24);
  return all.filter((x) => (x.t + ' ' + (x.s || '')).toLowerCase().includes(kw)).slice(0, 24);
}

function renderPalette(extra, active) {
  const items = paletteItems(extra);
  const box = $('#palList');
  box.innerHTML = items.map((it, i) => `<div class="pal-item${i === active ? ' on' : ''}" data-i="${i}" data-h="${esc(it.h)}" role="option" aria-selected="${i === active ? 'true' : 'false'}">
      <span class="ico">${it.act === 'check' ? '🩺' : it.act === 'warm' ? '♨️' : it.act === 'restartTunnels' ? '↻' : it.h === '/tunnels' ? '🛰' : it.h === '/rules' ? '⑃' : it.h === '/tools' ? '🧰' : it.h === '/observe' ? '📈' : it.h === '/settings' ? '⚙️' : it.h === '/monitor' ? '📊' : '▦'}</span>
      <span class="t">${esc(it.t)}</span><span class="s">${esc(it.s || '')}</span></div>`).join('')
    || '<div class="empty">没有匹配项</div>';
  return items;
}

async function openPalette() {
  if ($('#palWrap')) { $('#palWrap').remove(); return; }
  const wrap = document.createElement('div');
  wrap.id = 'palWrap';
  wrap.className = 'pal-wrap';
  wrap.innerHTML = `<div class="pal" role="dialog" aria-modal="true" aria-label="命令面板">
      <input id="palQ" placeholder="搜索页面、出口、规则…（↑↓ 选择，回车打开，Esc 关闭）" aria-label="命令面板搜索" />
      <div id="palList" role="listbox"></div></div>`;
  document.body.appendChild(wrap);
  $('#palQ').focus();
  let extra = [];
  let active = 0;
  try {
    const d = await loadState(true);
    extra = (d.state.tunnels || []).map((t) => ({ t: '出口：' + t.name, s: '隧道 ' + t.id, h: '/tunnels' }))
      // 只给命名隧道加「重启这一个」的动作项：quick 隧道每次重启都换域名，不适合随手点
      .concat((d.state.tunnels || []).filter((t) => t.mode === 'named').map((t) => ({
        t: '重启出口：' + t.name, s: '只重启这一个出口（域名不变）', h: '', act: 'restart:' + t.id,
      })))
      .concat((d.state.routes || []).map((r) => ({ t: '规则：' + (r.name || r.path), s: (r.path || '') + ' → ' + (r.upstream || ''), h: '/rules' })));
  } catch {}
  renderPalette(extra, active);
  const go = async (i) => {
    const items = paletteItems(extra);
    const it = items[i];
    if (!it) return;
    if (it.act) {
      wrap.remove();
      try {
        const msg = await runPaletteAction(it.act);
        if (msg) toast(msg, 'ok');
      } catch (e) { toast(e.message || '这个动作没成功'); }
      return;
    }
    location.href = it.h;
  };
  $('#palQ').addEventListener('input', () => { active = 0; renderPalette(extra, active); });
  $('#palQ').addEventListener('keydown', (e) => {
    const items = paletteItems(extra);
    if (e.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); renderPalette(extra, active); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); renderPalette(extra, active); e.preventDefault(); }
    else if (e.key === 'Enter') { go(active); e.preventDefault(); }
    else if (e.key === 'Escape') { wrap.remove(); }
  });
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) { wrap.remove(); return; }
    const it = e.target.closest('.pal-item');
    if (!it) return;
    // 这里原来写的是 [...box.children].indexOf(it) —— box 只在 renderPalette() 里是局部变量，
    // 到这个闭包里根本没定义 → 每次点条目都 ReferenceError（鼠标点没反应）。改用渲染时写进去的 data-i。
    const idx = Number(it.dataset.i);
    go(Number.isFinite(idx) ? idx : 0);
  });
}

/* ---------------- 主题 / 配色（v6：青花默认 / 水墨 / 宋瓷，各含深浅） ---------------- */
const THEME_KEY = 'cfp-theme';
const PALETTE_KEY = 'cfp-palette';
const PALETTE_DEFAULT = 'qinghua';
const PALETTE_IDS = ['qinghua', 'shuimo', 'songci'];
const THEME_COLORS = {
  qinghua: { light: '#fffef9', dark: '#0f1423' },
  shuimo: { light: '#f7f4ed', dark: '#36282b' },
  songci: { light: '#eef7f2', dark: '#15231b' },
};
function normPalette(v) { return PALETTE_IDS.indexOf(v) >= 0 ? v : PALETTE_DEFAULT; }
function updateMetaThemeColor() {
  const m = document.querySelector('meta[name="theme-color"]');
  if (!m) return;
  const p = normPalette(document.documentElement.dataset.palette);
  const t = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  m.setAttribute('content', (THEME_COLORS[p] || THEME_COLORS[PALETTE_DEFAULT])[t]);
}
function notifyAppearance() {
  try { window.dispatchEvent(new CustomEvent('cfp-appearance')); } catch (e) { /* ignore */ }
}
function applyTheme(v) {
  if (v === 'light' || v === 'dark') document.documentElement.dataset.theme = v;
  const b = $('#btnTheme');
  if (b) b.textContent = document.documentElement.dataset.theme === 'light' ? '☀️' : '🌙';
  updateMetaThemeColor();
  notifyAppearance();
}
function applyPalette(v) {
  document.documentElement.dataset.palette = normPalette(v);
  updateMetaThemeColor();
  notifyAppearance();
}
/** 退出登录：清掉服务端会话再回登录页。 */
async function doLogout() {
  try { await fetch('/api/logout', { method: 'POST', headers: { 'X-Requested-With': 'cfp' } }); } catch {}
  location.href = '/login';
}

/* ---------------- 界面语言（中 / 英） ----------------
 * 服务端把 <html lang> 与 window.__CFP_LANG / __CFP_DICT 注进来；
 * 这里按「中文原文 → 英文」精确匹配替换文本与常用属性。
 * 翻译不到的保留中文，避免机翻翻车。
 */
const LANG = window.__CFP_LANG === 'en' ? 'en' : 'zh';
const DICT = window.__CFP_DICT || {};
const LANG_COOKIE = 'cfp_lang';

// 带数字/时间的动态文案：先整串模式匹配，再退回「词组替换」
const NUMPAT = [
  [/^(\d{1,2}:\d{2}) · 共 (\d+) 次改动 · 合计 ([\d.]+) · 失败 (\d+)$/, '$1 · $2 changes · total $3 · failed $4'],
  [/^(\d{1,2}:\d{2}) · 共 (\d+) 次 · 合计 ([\d.]+) · 其中错误 (\d+)$/, '$1 · $2 requests · total $3 · errors $4'],
  [/^(\d{1,2}:\d{2}) · 共 (\d+) 次请求 · (.+)$/, '$1 · $2 requests · $3'],
  [/^(\d{1,2}:\d{2}) · 共 (\d+) 次$/, '$1 · $2 requests'],
  [/^(\d{1,2}:\d{2}) · (\d+)\/(\d+) 在线$/, '$1 · $2/$3 online'],
  [/^(\d{1,2}:\d{2}) · 面板(.*?) (\d+) · (.+?) (\d+)$/, '$1 · panel$2 $3 · $4 $5'],
  [/^(\d+)\/(\d+) 出口在线$/, '$1/$2 exits online'],
  [/^(\d+)\/(\d+) 在线$/, '$1/$2 online'],
  [/^共 (\d+) 条 · 第 (\d+) ?\/ ?(\d+) 页$/, '$1 rows · page $2/$3'],
  [/^共 (\d+) 次$/, '$1 requests'],
  [/^合计 (\d+) 次$/, 'sum $1'],
  [/^失败 (\d+) 次$/, '$1 failures'],
  [/^峰值 (\d+)\/小时$/, 'peak $1/h'],
  [/^(\d+) 个采样点$/, '$1 samples'],
  [/^(\d+) 份（上限 (\d+)）$/, '$1 backups (max $2)'],
  [/^(\d+) 分钟$/, '$1 min'],
  [/^(\d+) 秒$/, '$1 s'],
  [/^命中 (\d+) · 错 (\d+) · p95 (\d+)ms$/, '$1 hits · $2 errors · p95 $3ms'],
  [/^另有 (\d+) 个请求没有命中任何规则（其中 (\d+) 个 4xx、(\d+) 个 5xx）.*$/, '$1 requests matched no rule ($2 4xx, $3 5xx).'],
  [/^(.+?)（失败）$/, '$1 (failed)'],
  [/^配置里 (\d+) 条，?(\d+) 条专属$/, 'config: $1 rules, $2 scoped'],
  [/^监听 ([:\d.]+)$/, 'listening on $1'],
  [/^错误 (\d+) 次（(\d+)%）$/, '$1 errors ($2%)'],
  [/^TCP 通 · (\d+)ms$/, 'TCP OK · $1ms'],
  [/^TCP 不通 · (.+)$/, 'TCP failed · $1'],
  [/^最近 (\d+) 条$/, 'latest $1'],
  [/^(\d+) 个来源 IP$/, '$1 source IP'],
  [/^窗口内共 (\d+) 次被拒，最后一次 (.+)$/, '$1 rejected in window, last at $2'],
  [/^采样 (\d+) 条$/, 'sampled $1 rows'],
  [/^已运行 (\d+) 秒$/, 'uptime $1s'],
  [/^已运行 (.+)$/, 'uptime $1'],
  [/^更新于 ([:\d]+)$/, 'updated $1'],
  [/^最近 (\d+) 小时；另有 (\d+) 次没命中任何规则（(.+?)），其中 5xx (\d+) 次$/, 'last $1h; $2 more matched no rule ($3), $4 of them 5xx'],
  [/^(\d+) 条专属规则$/, '$1 scoped rules'],
  [/^出口：(.+?)（(\d+)）$/, 'exit: $1 ($2)'],
  [/^出口：(.+)$/, 'exit: $1'],
  [/^粘贴一条规则的 JSON，例如 (.+)$/, 'Paste a rule as JSON, e.g. $1'],
  [/^版本 (.+)$/, 'version $1'],
  [/^(.+?)（Caddy 侧 (\d+)MB × (\d+) 份自动轮转）$/, '$1 (Caddy side rotates ${2}MB × ${3})'],
  [/^(.+?) · (\d+) →$/, '$1 · $2 →'],
  // v0.29.117：英文界面里带数字的文案（相对时间、计数、体检摘要等）
  [/^(\d+) 秒前$/, '$1 s ago'],
  [/^(\d+) 分钟前$/, '$1 min ago'],
  [/^(\d+) 分钟前检查过$/, 'checked $1 min ago'],
  [/^(\d+) 小时前$/, '$1 h ago'],
  [/^(\d+) 天前$/, '$1 d ago'],
  [/^(\d+) 天$/, '$1 d'],
  [/^([\d.]+)% 错误$/, '$1% errors'],
  [/^(\d+) 个 (4xx|5xx|3xx|2xx)$/, '$1 $2'],
  [/^(\d+) 次（2xx (\d+) · 3xx (\d+) · 4xx (\d+) · 5xx (\d+)）$/, '$1 requests (2xx $2 · 3xx $3 · 4xx $4 · 5xx $5)'],
  [/^(\d+) 点 · 通知 (\d+) 条（两台共享）$/, '$1 points · $2 notifications (shared by both instances)'],
  [/^(\d+) 条 \/ ([\d.]+) KB（上限 (\d+) 条 \/ (\d+) KB），最早一条 ([\d.]+) 小时前$/, '$1 rows / $2 KB (max $3 rows / $4 KB), oldest $5 h ago'],
  [/^(\d+) 条上游 · 由主实例探测 (\d+) 秒前$/, '$1 upstreams · probed by the primary $2 s ago'],
  [/^(\d+) 条上游$/, '$1 upstreams'],
  [/^上次体检：(.+?)，(\d+) 项全部通过（.*）$/, 'Last check: $1, all $2 checks passed'],
  [/^v?([\d.]+) · 隧道 (\d+)\/(\d+)$/, 'v$1 · tunnels $2/$3'],
  [/^(\d+) 个版本$/, '$1 versions'],
  [/^(\d+) 项提醒$/, '$1 warnings'],
  [/^(\d+) 项按设计跳过$/, '$1 skipped by design'],
  [/^(\d+) 项失败$/, '$1 failed'],
  // v0.29.117 第二批
  [/^没有出口在线 · 体检 (\d+)\/(\d+)$/, 'no exit online · checks $1/$2'],
  [/^共 (\d+) 条规则，全部对所有出口生效$/, '$1 rules, all applying to every exit'],
  [/^共 (\d+) 条规则，其中 (\d+) 条仅限单出口$/, '$1 rules, $2 scoped to a single exit'],
  [/^只对 (.+?) 生效$/, 'applies only to $1'],
  [/^公网地址：(.+)$/, 'Public URL: $1'],
  [/^读不到 Docker：(.+)$/, 'Cannot reach Docker: $1'],
  [/^面板刚更新到 (v[\d.]+)：.*$/, 'Panel just updated to $1: the browser and edge cache still hold the previous version, so the first visit is slower. Click warm-up to prepare the new assets (about ten seconds); this notice disappears by itself once done.'],
  [/^进程退出 code=(\d+)$/, 'process exited with code $1'],
  [/^重连 ×(\d+)$/, 'reconnects ×$1'],
  // v0.29.123：图表 aria-label / 下钻 title / 命中计数 —— 英文界面最后一批长句
  [/^最近 (\d+) 小时访问量柱状图：合计 (\d+) 次，其中错误 (\d+) 次，峰值 (\d+) 次\/小时；每根柱子的具体数值可用鼠标悬停查看$/, 'Last $1h traffic: $2 requests, $3 errors, peak $4/h. Hover a bar for its exact value.'],
  [/^最近 (\d+) 小时访问量柱状图：合计 (\d+) 次，其中错误 (\d+) 次，峰值 (\d+) 次\/小时$/, 'Last $1h traffic: $2 requests, $3 errors, peak $4/h'],
  [/^最近 (\d+) 小时变更趋势柱状图：合计 (\d+) 次改动，失败 (\d+) 次；每根柱子的具体数值可用鼠标悬停查看$/, 'Last $1h changes: $2 changes, $3 failed. Hover a bar for its exact value.'],
  [/^最近 (\d+) 小时变更趋势柱状图：合计 (\d+) 次改动，失败 (\d+) 次$/, 'Last $1h changes: $2 changes, $3 failed'],
  [/^出口在线数历史折线图：当前 (\d+) \/ (\d+) 在线，区间最低 (\d+)，共 (\d+) 个采样点$/, 'Exit online history: $1/$2 online now, min $3, $4 samples'],
  [/^最近 (\d+) 小时各规则流量堆叠图：(.+)$/, 'Last $1h traffic by rule: $2'],
  [/^合计 (\d+) 次，其中错误 (\d+) 次，峰值 (\d+) 次\/小时$/, 'sum $1, $2 errors, peak $3/h'],
  [/^另外 (\d+) 条请求打在不属于任何出口的域名上（.*）$/, '$1 more requests hit a domain not bound to any exit (click to see which)'],
  [/^上次体检 (\d+) 分钟前：(\d+)\/(\d+) 项通过 点进「监控」页可以重新体检$/, 'Checked $1 min ago: $2/$3 passed. Open Monitor to re-run.'],
  [/^上次体检 (\d+) 小时前：(\d+)\/(\d+) 项通过 点进「监控」页可以重新体检$/, 'Checked $1 h ago: $2/$3 passed. Open Monitor to re-run.'],
  [/^上次体检 (.+?)前：(\d+)\/(\d+) 项通过 点进「监控」页可以重新体检$/, 'Checked $1 ago: $2/$3 passed. Open Monitor to re-run.'],
  [/^只显示状态码 ≥(\d+) 的请求$/, 'Show only requests with status ≥ $1'],
  [/^下钻：最近 (2xx|3xx|4xx|5xx) 的曲线与明细$/, 'Drill down: recent $1 curve and details'],
  [/^最近窗口里这个路径命中 (\d+) 次$/, 'This path matched $1 times in this window'],
  [/^(\d+)\/(\d+) 出口在线 · 体检 (\d+)\/(\d+)$/, '$1/$2 exits online · checks $3/$4'],
  [/^(.+?) · (\d+) 次$/, '$1 · $2 times'],
  [/^(\d+) 分 (\d+) 秒$/, '$1 min $2 s'],
  [/^(\d+) 次没命中任何规则（(.+?)），其中 5xx (\d+)$/, '$1 requests matched no rule ($2), $3 of them 5xx'],
  [/^当前 (v[\d.]+)$/, 'current $1'],
  [/^· 最慢 (\d+)$/, '· slowest $1'],
  // 监控页的体检历史：柱状条 title 是「12-03 02:25 · 16/16 通过」这种日期+结果组合，
  // 全部由数据拼出来，只能按形状匹配；顺序上「· 快速 ·」「· N 项警告 失败：」要先于普通形状。
  [/^(\d{2}-\d{2} \d{2}:\d{2}) · 快速 · (\d+)\/(\d+) 通过$/, '$1 · quick · $2/$3 passed'],
  [/^(\d{2}-\d{2} \d{2}:\d{2}) · (\d+)\/(\d+) 通过 · (\d+) 项警告 失败：(.+)$/, '$1 · $2/$3 passed · $4 warnings, failed: $5'],
  [/^(\d{2}-\d{2} \d{2}:\d{2}) · (\d+)\/(\d+) 通过 · (\d+) 项警告$/, '$1 · $2/$3 passed · $4 warnings'],
  [/^(\d{2}-\d{2} \d{2}:\d{2}) · (\d+)\/(\d+) 通过$/, '$1 · $2/$3 passed'],
  [/^上次体检（(.+?)）有 (\d+) 项失败：(.+)$/, 'Last check $1 ago: $2 failed — $3'],
  [/^上次体检 (\d+) 分钟前：(\d+)\/(\d+) 项通过 失败项：(.+)$/, 'Last check $1 min ago: $2/$3 passed — failed: $4'],
  [/^上次体检 (\d+) 分钟前：(\d+)\/(\d+) 项通过 点进「监控」页可以重新体检$/, 'Last check $1 min ago: $2/$3 passed. Open Monitor to run it again'],
  [/^更早的记录已被丢弃（只保留最近 (\d+) 次）—— 点一下看说明$/, 'Older records were dropped (only the latest $1 are kept) — click for details'],
  [/^「快速」跳过要过 Cloudflare 的出口探测，通常 1 秒内出结果$/, '"Quick" skips exit probes that go through Cloudflare, usually finishes within a second'],
  [/^次（(\d+)%）$/, 'times ($1%)'],
  // 面板日志（首页「最近日志」卡）：这些是服务端 log() 写下的中文串，
  // 只翻最常见的几类，其余保持原样（日志本就是中文记录，运维也照中文看）。
  [/^已下发 (\d+) 条代理规则到 Caddy（监听 (.+?)）$/, 'pushed $1 routes to Caddy (listen $2)'],
  [/^面板登录成功（(.+?)，(.+?) 只读）$/, 'signed in from $1 as $2 (readonly)'],
  [/^面板登录成功（(.+?)，(.+?)）$/, 'signed in from $1 as $2'],
  [/^面板登录失败（(.+?)，本窗口还剩 (\d+) 次机会）$/, 'sign-in failed ($1, $2 attempts left)'],
  [/^通知已发送（([\w.]+) → (.+?)）HTTP (\d+)$/, 'notification sent ($1 → $2) HTTP $3'],
  [/^缓存预热：(.+?) → 成功 (\d+)\/(\d+)，HIT (\d+)$/, 'cache warm: $1 → $2/$3 ok, HIT $4'],
  [/^保留最近 (\d+) 天，每天一个文件$/, 'keeps the last $1 days, one file per day'],
  [/^面板自检 (\d+) 项失败$/, 'panel self-check: $1 failed'],
  [/^连续 (\d+) 次启动失败（code=(\d+)），已暂停自动重试。看看上面的日志，修好后点「启动」。$/,
    'Failed to start $1 times in a row (code=$2); auto-retry paused. Check the log above, fix it, then click Start.'],
  [/^(\d+) 项通过，(\d+) 项提醒$/, '$1 passed, $2 warnings'],
];

// 词组级兜底：只替换单位词，尽量不破坏语法
const WORDS = [
  ['次改动', ' changes'], ['次请求', ' requests'], ['其中错误', 'errors '], ['合计', 'sum '],
  ['个采样点', ' samples'], ['出口在线', ' exits online'], ['在线', ' online'],
  ['峰值', 'peak '], ['每秒', '/s'], ['小时', 'h'], ['分钟', 'min'], ['毫秒', 'ms'],
  ['区间最低', 'min '], ['次没命中任何规则', ' matched no rule'], ['次改动', ' changes'],
];

function tNum(s) {
  if (LANG !== 'en') return null;
  for (const [re, rep] of NUMPAT) {
    if (re.test(s)) return s.replace(re, rep);
  }
  if (/[\u4e00-\u9fff]/.test(s) && /\d/.test(s)) {
    let out = s;
    for (const [a, b] of WORDS) out = out.split(a).join(b);
    if (!/[\u4e00-\u9fff]/.test(out)) return out;
  }
  return null;
}

function t(zh) {
  if (LANG !== 'en') return zh;
  const hit = DICT[zh];
  if (hit) return hit;
  const num = tNum(String(zh || '').trim());
  return num || zh;
}

// 词典以「原文」为键，但页面里的文本节点常带换行/多空格（HTML 缩进），
// 直接查会漏。加一份「空白归一化」的索引做兜底。
let DICT_NORM = null;
function normKey(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
function dictLookup(raw) {
  const s = normKey(raw);
  if (!s) return null;
  if (DICT[s]) return DICT[s];
  if (!DICT_NORM) {
    DICT_NORM = Object.create(null);
    for (const k of Object.keys(DICT)) DICT_NORM[normKey(k)] = DICT[k];
  }
  if (DICT_NORM[s]) return DICT_NORM[s];
  // 「🔄 刷新」「＋ 添加规则」这类带前缀符号的，剥掉符号再查
  const stripped = s.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  const hit = DICT[stripped] || (DICT_NORM && DICT_NORM[stripped]);
  if (stripped && hit) return (s.slice(0, s.length - stripped.length) + hit);
  const num = tNum(s);
  if (num) return num;
  if (stripped) {
    const n2 = tNum(stripped);
    if (n2) return s.slice(0, s.length - stripped.length) + n2;
  }
  return null;
}

// 原生弹窗也走词典（toast/confirm/alert/prompt 的文案都是中文原文做键）
const _confirm = window.confirm.bind(window);
const _alert = window.alert.bind(window);
const _prompt = window.prompt.bind(window);
window.confirm = (m) => _confirm(t(String(m == null ? '' : m)));
window.alert = (m) => _alert(t(String(m == null ? '' : m)));
window.prompt = (m, d) => _prompt(t(String(m == null ? '' : m)), d);
window.__cfpT = t;

const LANG_SKIP = /^(SCRIPT|STYLE|PRE|CODE|TEXTAREA)$/;
const translated = new WeakSet();

/** 把文本节点按字典换掉：整段精确匹配才翻，匹配不到就保持原文（不机翻）。 */
function translateText(root) {
  if (LANG !== 'en') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  const jobs = [];
  let n = walker.nextNode();
  while (n) {
    if (!translated.has(n)) {
      const p = n.parentElement;
      if (p && !LANG_SKIP.test(p.tagName)) {
        const raw = n.nodeValue || '';
        const key = raw.replace(/\s+/g, ' ').trim();
        const en = key.length > 0 ? dictLookup(raw) : null;
        if (en && en !== key) jobs.push([n, raw, en]);
        else translated.add(n);
      }
    }
    n = walker.nextNode();
  }
  jobs.forEach(([node, raw, en]) => {
    const lead = (raw.match(/^\s*/) || [''])[0];
    const tail = (raw.match(/\s*$/) || [''])[0];
    node.nodeValue = lead + en + tail;
    translated.add(node);
  });
}

/** 属性也翻：title / placeholder / aria-label / value（按钮文字走文本节点） */
function translateAttrs(root) {
  if (LANG !== 'en') return;
  // data-label 也要翻：手机端表格堆叠成卡片后，列名由 CSS 的 attr(data-label) 渲染出来
  root.querySelectorAll('[title],[placeholder],[aria-label],[data-label]').forEach((el) => {
    ['title', 'placeholder', 'aria-label', 'data-label'].forEach((attr) => {
      const v = el.getAttribute(attr);
      if (!v) return;
      const hit = dictLookup(v);
      if (hit && hit.trim() !== v.trim()) el.setAttribute(attr, hit);
    });
  });
}

function translateTree(root) {
  if (LANG !== 'en') return;
  translateText(root && root.nodeType ? root : document);
  translateAttrs(root && root.querySelectorAll ? root : document);
}

function setLang(lang) {
  document.cookie = `${LANG_COOKIE}=${lang}; path=/; max-age=31536000; samesite=lax`;
  location.reload();
}

function initLang() {
  const b = $('#btnLang');
  if (b) b.addEventListener('click', () => setLang(LANG === 'en' ? 'zh' : 'en'));
  translateTree(document);
  // 各页会不停重画局部区域：优先用 MutationObserver，另加低频兜底扫描
  if (window.MutationObserver && document.body) {
    let queued = false;
    const mo = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      setTimeout(() => { queued = false; translateTree(document); }, 40);
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }
  // 兜底整树扫描：MutationObserver 已经覆盖「新节点/文本改动」，
  // 这里只在页面启动后补 24 次（约 60 秒），之后停掉 —— 别让它 2.5 秒一次扫到天荒地老。
  let left = 24;
  const safety = setInterval(() => {
    translateTree(document);
    if (--left <= 0) clearInterval(safety);
  }, 2500);
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  // 默认浅色：不跟 prefers-color-scheme（v6 默认是浅色青花）
  applyTheme(saved === 'dark' ? 'dark' : 'light');
  applyPalette(localStorage.getItem(PALETTE_KEY) || PALETTE_DEFAULT);
  initLang();
  const lo = $('#btnLogout');
  if (lo) lo.addEventListener('click', doLogout);
  const pal = $('#btnPalette');
  if (pal) pal.addEventListener('click', () => openPalette());
  const qp = $('#btnQuickPal');
  if (qp) qp.addEventListener('click', () => openPalette());
  const b = $('#btnTheme');
  if (b) b.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    applyTheme(next);
    localStorage.setItem(THEME_KEY, next);
  });
  window.addEventListener('storage', (e) => {
    if (e.key === THEME_KEY) applyTheme(e.newValue === 'dark' ? 'dark' : 'light');
    else if (e.key === PALETTE_KEY) applyPalette(e.newValue);
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  });
}

/* ---------------- 时间 / 数字 ---------------- */
const pad2 = (n) => String(n).padStart(2, '0');
function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d)) return '';
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function fmtClock() {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function hm(ms) { return ms == null || ms === '' ? '' : ms + 'ms'; }

/* ---------------- 状态词 ---------------- */
const STATUS = {
  stopped: ['已停止', ''],
  starting: ['启动中', 'warn'],
  running: ['运行中', 'ok'],
  stopping: ['停止中', 'warn'],
  error: ['异常', 'err'],
};
function statusPill(st) {
  const [text, cls] = STATUS[st] || [st || '未知', ''];
  return `<span class="pill ${cls}"><span class="dot ${cls}"></span>${esc(text)}</span>`;
}

/* ---------------- 分页 ---------------- */
const PER_PAGE = 5;
const pageCount = (n) => Math.max(1, Math.ceil(n / PER_PAGE));
function pagerHtml(page, pages, total) {
  if (!total) return '';
  return `<div class="pager">
      <span class="muted">共 ${total} 条 · 第 ${page} / ${pages} 页</span>
      <button class="sm ghost" data-page="1" ${page <= 1 ? 'disabled' : ''}>« 首页</button>
      <button class="sm ghost" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>← 上一页</button>
      <button class="sm ghost" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>下一页 →</button>
      <button class="sm ghost" data-page="${pages}" ${page >= pages ? 'disabled' : ''}>末页 »</button>
    </div>`;
}
function bindPager(box, onPage) {
  $$('[data-page]', box).forEach((b) => b.addEventListener('click', () => {
    const p = parseInt(b.dataset.page, 10);
    if (p >= 1) onPage(p);
  }));
}

/* ---------------- 剪贴板 ---------------- */
async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t);
    toast('已复制到剪贴板', 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = t;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('已复制到剪贴板', 'ok'); } catch { toast('复制失败，请手动选择', 'err'); }
    ta.remove();
  }
}

/* ---------------- 全局状态（每页各自拉，存在 window.ST） ---------------- */
window.ST = null;
let stateInflight = null;
async function loadState(force = false) {
  if (!force && window.ST) return window.ST;
  // force 也要有个下限：观测页、监控页各自 loadState(true)，页面刚加载完就会再打一次
  // 同一个 8KB /api/state。2 秒内的缓存足够新，直接复用。
  if (force && window.ST && Date.now() - (window.ST_AT || 0) < 2000) return window.ST;
  if (stateInflight) return stateInflight;
  stateInflight = api('/api/state').then((d) => {
    window.ST = d;
    window.ST_AT = Date.now();
    stateInflight = null;
    applyRole(d);
    return d;
  }).catch((e) => {
    stateInflight = null;
    throw e;
  });
  return stateInflight;
}
/* ---------------- 角色感知 ----------------
   以前只读账号要「点一下才 403」，看起来像坏了。现在 /api/state 会下发 role，
   页面一进来就知道自己能不能改，写入口直接禁用并说明原因。 */
const WRITE_IDS = new Set([
  'btnSave', 'btnSaveSettings', 'btnAdd', 'btnCreate', 'btnAddRule', 'btnImport', 'btnDoImport',
  'btnAddTunnel', 'btnPanelAuth', 'btnViewer', 'btnOper', 'btnTotpSetup', 'btnTotpEnable',
  'btnTotpDisable', 'btnShareAdd', 'btnCfCreate', 'btnNewTunDo', 'btnHostAdd', 'btnCfgApply',
  'btnCfgSnap', 'btnSessRevokeAll', 'btnSessKickOthers', 'btnCfSave', 'btnOperator',
]);
const WRITE_ACT = new Set(['del', 'start', 'stop', 'restart', 'save', 'dup', 'restore']);
let CFP_ROLE = 'admin';
let roWarned = false;

function isWriteTarget(el) {
  if (!el || !el.closest) return false;
  const idEl = el.closest('[id]');
  if (idEl && WRITE_IDS.has(idEl.id)) return true;
  if (el.closest('[data-write="1"]')) return true;
  const actEl = el.closest('[data-act]');
  if (actEl && WRITE_ACT.has(actEl.dataset.act)) return true;
  const btn = el.closest('button');
  if (btn && btn.type === 'submit') return true;
  return false;
}

function applyRole(d) {
  const role = (d && d.role) || CFP_ROLE || 'admin';
  CFP_ROLE = role;
  document.body.dataset.role = role;
  const ro = role === 'viewer' || (d && d.canWrite === false);
  document.body.dataset.readonly = ro ? '1' : '';
  const tag = $('#roleTag');
  if (tag) {
    tag.textContent = role === 'viewer' ? '只读账号' : role === 'operator' ? '运维账号' : '';
    tag.classList.toggle('hidden', role === 'admin');
    tag.classList.toggle('warn', role === 'viewer');
  }
  // 主按钮视觉上弱化（真正拦截在点击守卫里，动态生成的按钮也能盖住）
  document.querySelectorAll('.btn.primary').forEach((b) => {
    b.disabled = ro;
    if (ro) b.title = '只读账号不能修改配置';
  });
}

function markRoleHint() {
  if (CFP_ROLE === 'admin') return;
  const bar = document.getElementById('roBanner');
  if (bar) return;
  const el = document.createElement('div');
  el.id = 'roBanner';
  el.className = 'hint warn robar';
  el.setAttribute('role', 'status');
  el.innerHTML = CFP_ROLE === 'viewer'
    ? '<b>只读账号</b>：可以看所有页面，改不了任何配置。需要改的话用管理员账号登录。'
    : '<b>运维账号</b>：能管隧道、规则、分享，不能改安全设置与账号。';
  document.body.prepend(el);
}

document.addEventListener('click', (e) => {
  if (CFP_ROLE === 'admin') return;
  if (!isWriteTarget(e.target)) return;
  markRoleHint();
  e.preventDefault();
  e.stopPropagation();
  if (!roWarned) { roWarned = true; toast('只读账号不能修改配置', 'warn'); }
}, true);

window.__cfpRole = () => CFP_ROLE;

function rtOf(id, d = window.ST) {
  const list = (d && d.runtime && d.runtime.tunnels) || [];
  return list.find((x) => x.id === id) || { status: 'stopped', url: '' };
}
function caddyOk(d = window.ST) { return !!(d && d.runtime && d.runtime.caddy && d.runtime.caddy.ok); }

/* ---------------- 轮询工具 ---------------- */
/**
 * 页面不可见时彻底停表：定时器在后台照样跑，手机锁屏、切到别的标签页时
 * 每 5 秒拉一次 /api/state、重画三张图，纯属白耗流量和电。
 * 回到前台立刻补跑一次，用户不会看到过期数据。
 */
function cfpEvery(ms, fn) {
  let timer = null;
  const run = () => {
    if (document.hidden) return;
    try {
      const r = fn();
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch { /* 单次失败不该拖垮整条轮询链 */ }
  };
  const start = () => { if (timer === null) timer = setInterval(run, ms); };
  const stop = () => { if (timer !== null) { clearInterval(timer); timer = null; } };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else { start(); run(); }
  });
  start();
  return { stop, start, run };
}
window.cfpEvery = cfpEvery;

/* ---------------- 日志流 ---------------- */
/**
 * 日志流（SSE）。页面切到后台就断开、回到前台重连：
 * SSE 连接即使在后台也会被服务端持续推送，手机流量伤不起；反正回到前台会补拉一次最近的日志。
 */
function openLogStream(onLine) {
  let es = null;
  const open = () => {
    if (es) return;
    try {
      es = new EventSource('/api/logs/stream');
      es.onmessage = (ev) => {
        try { onLine(JSON.parse(ev.data)); } catch { /* 忽略坏帧 */ }
      };
      es.onerror = () => { /* 浏览器自己会重连；断网/休眠时靠可见性事件再拉一次 */ };
    } catch { es = null; }
  };
  const close = () => { if (es) { try { es.close(); } catch { /* 已经关了 */ } es = null; } };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) close();
    else { open(); }
  });
  // 离开页面主动关：不关的话浏览器会把还在飞的 SSE 请求记成 ERR_ABORTED
  window.addEventListener('pagehide', close);
  open();
  return { close, reopen: open };
}

/* ---------------- 顶部健康指示 ---------------- */
function paintHealth(d) {
  const list = (d.state && d.state.tunnels) || [];
  const running = list.filter((t) => rtOf(t.id, d).status === 'running').length;
  const box = $('#healthDot');
  const txt = $('#healthText');
  const standby = d.mode === 'standby';
  // 自检摘要：定时每 5 分钟跑一次（见 server.js），侧栏顺手带一句，不用特意去监控页看
  const sc = (d.runtime || {}).selfcheck;
  const scOk = !sc || !sc.fail;
  if (box) box.className = 'dot ' + (sc && sc.fail ? 'err' : standby ? 'warn' : running ? 'ok' : 'err');
  if (txt) {
    let line = (standby ? '备份实例 · ' : '') + (running ? `${running}/${list.length} 出口在线` : '没有出口在线');
    if (sc && sc.at) line += ` · 体检 ${sc.total - sc.fail}/${sc.total}`;
    txt.textContent = line;
    const bits = [];
    if (standby) bits.push('当前是只读备份实例；写操作会被拒绝，主实例接管后自动恢复');
    if (sc && sc.at) {
      bits.push(`上次体检 ${Math.round((Date.now() - sc.at) / 60000)} 分钟前：${sc.total - sc.fail}/${sc.total} 项通过`);
      if (!scOk) bits.push('失败项：' + (sc.bad || []).map((x) => x.name).join('、'));
      bits.push('点进「监控」页可以重新体检');
    }
    txt.title = bits.join('\n');
  }
}


// ---------------- 未保存改动：离开前提醒 ----------------
// 各页面在 markDirty()/保存成功时调用 __cfpSetUnsaved('rules', true/false)。
// 页面内跳转用 confirm 拦，关标签/刷新用 beforeunload 拦。
const unsaved = { rules: false, tunnels: false, settings: false };
function anyUnsaved() { return unsaved.rules || unsaved.tunnels || unsaved.settings; }
function renderUnsaved() {
  const b = $('#unsaved');
  if (b) b.classList.toggle('hidden', !anyUnsaved());
  document.body.classList.toggle('has-unsaved', anyUnsaved());
}
function setUnsaved(kind, val) {
  if (!(kind in unsaved)) return;
  unsaved[kind] = !!val;
  renderUnsaved();
}
window.__cfpSetUnsaved = setUnsaved;
window.__cfpAnyUnsaved = anyUnsaved;

window.addEventListener('beforeunload', (e) => {
  if (!anyUnsaved()) return undefined;
  e.preventDefault();
  e.returnValue = '';
  return '';
});
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || !anyUnsaved()) return;
  if (a.target === '_blank' || e.metaKey || e.ctrlKey) return;
  if (!confirm('有还没保存的改动，离开这些改动会丢失。确定要走吗？')) {
    e.preventDefault();
    e.stopPropagation();
  }
}, true);

// ---- 新版本提示：每 6 小时问一次，有新版就在版本号后面挂个角标
function checkUpdate() {
  const KEY = 'cfp-ver-check';
  try {
    const last = Number(localStorage.getItem(KEY) || 0);
    if (Date.now() - last < 6 * 3600e3) return;
  } catch (e) { /* 隐私模式忽略 */ }
  fetch('/api/version/latest', { headers: { Accept: 'application/json' } })
    .then((r) => r.json())
    .then((d) => {
      try { localStorage.setItem(KEY, String(Date.now())); } catch (e) { /* ignore */ }
      if (!d || !d.ok || !d.hasUpdate) return;
      const ver = document.querySelector('.side .brand .ver');
      if (!ver || document.querySelector('#verBadge')) return;
      const a = document.createElement('a');
      a.id = 'verBadge';
      a.className = 'ver-badge';
      a.href = d.url || '#';
      a.target = '_blank';
      a.rel = 'noopener';
      a.title = (typeof LANG !== 'undefined' && LANG === 'en')
        ? 'New version v' + d.latest + ' (running v' + d.current + ')'
        : '有新版本 v' + d.latest + '（当前 v' + d.current + '）';
      a.textContent = '↑ v' + d.latest;
      ver.parentNode.insertBefore(a, ver.nextSibling);
    })
    .catch(() => { /* 失败静默 */ });
}

document.addEventListener('DOMContentLoaded', () => {
  // PWA：装上后像 App 一样打开；只缓存静态资源，配置类请求永不缓存
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/assets/sw.js').catch(() => {});
  }
  initTheme();
  checkUpdate();
  const y = $('#year');
  if (y) y.textContent = new Date().getFullYear();
  // 侧栏健康指示：每页都刷一次，失败静默
  loadState().then((d) => { paintHealth(d); markRoleHint(); }).catch(() => {});
  cfpEvery(15000, () => loadState(true).then(paintHealth));
});
