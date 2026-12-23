'use strict';
/**
 * 证书与域名到期看门狗（v0.29.87）
 *
 * 为什么要有这个：面板的「监控」页本来就能查边缘证书，但**得人主动去看**。
 * 证书这东西坏起来是「某天早上所有域名一起报红」，没人会天天点那个刷新按钮。
 * 所以这里做成两件事：
 *   ① leader 每 6 小时自动查一次边缘证书，快到期就推一条通知；
 *   ② 域名注册到期也一起盯（但只能靠手填，原因见下）。
 *
 * 关于域名注册到期：Cloudflare 的 registrar API 只对「域名也托管在 Cloudflare」的
 * zone 返回记录；jianghugs.shop 实际注册在 spaceship，`/registrar/domains` 返回空数组。
 * 退路是 RDAP，但要按顺序试对地方（2026-12-02 实测）：
 *   ① IANA bootstrap（data.iana.org/rdap/dns.json）找该后缀的**注册局** RDAP；
 *      注意注册局那台经常对同一出口 IP 限流（.shop 的 gmoregistry 实测连续 429）；
 *   ② 注册商自己的 RDAP 反而稳：spaceship / namecheap / go-daddy / dynadot 都是 200；
 *   ③ 都拿不到才回落到手填——填一次管一年，比给个查不到就沉默的按钮强。
 *
 * 存盘 data/certwatch.json 只放「上次检查的时间与结果」：重启不丢、监控页能显示上次检查时间、
 * 拿不到 Cloudflare 凭据时也不会把已知信息一起忘掉。
 */

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');
const { log } = require('./util');
const _state = require('./state');
const state = _state.stateProxy;
const { cfApi } = require('./integrations');
const { getCertExpiry } = require('./tlsprobe');
const { notify } = require('./notify');

/** ≤30 天开始提醒（Cloudflare 自动续期通常提前 30 天换发，这时候没换就是真有问题） */
const WARN_DAYS = 30;
/** ≤7 天算故障：体检里报红 */
const FAIL_DAYS = 7;
/** 自动检查间隔：证书到期以天为单位，6 小时一次已经足够密 */
const TICK_MS = 6 * 3600e3;
/** 同一件事一天最多提醒一次 */
const NOTIFY_COOLDOWN = 20 * 3600;

const FILE = () => path.join(DATA_DIR, 'certwatch.json');

function readCache() {
  try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { return null; }
}
function writeCache(obj) {
  const p = FILE();
  const t = `${p}.tmp`;
  try {
    fs.writeFileSync(t, JSON.stringify(obj, null, 2));
    fs.renameSync(t, p);
  } catch (e) {
    log('证书看门狗：写不进 data/certwatch.json（' + (e.code || e.message) + '）', 'panel');
  }
}

/** 到期日 → 还剩几天（当天算 0，已过期为负数）；认 YYYY-MM-DD 与 ISO 串 */
function daysUntil(v) {
  if (!v) return null;
  let t = NaN;
  if (typeof v === 'number') t = v > 1e12 ? v : NaN;
  else {
    const s = String(v).trim();
    // date 输入框给的是 2027-02-01：按本地零点算，避免 UTC 时区差一天
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    t = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : Date.parse(s);
  }
  if (!Number.isFinite(t)) return null;
  return Math.ceil((t - Date.now()) / 86400000);
}

// ---- 边缘证书（Cloudflare zone 的 certificate_packs + TLS 握手实测）
// TLS 探测很慢（每个域名一次握手），进程内缓存 6 小时；热路径（监控页刷新、体检）只读缓存结果
let _tlsCache = { at: 0, m: {} };

/**
 * 给通配证书挑实际能握手的 host。
 * Cloudflare 的 Universal SSL，hosts 是 jianghugs.shop + *.jianghugs.shop，
 * 但 apex / www 经常没有 DNS（只有 demo. / panel. 等子域解析）。
 * 只探 apex 会 ENOTFOUND，daysLeft 就永远是 null。所以先拿 routes / tunnels 里
 * 真在用的、能匹配这张证书的 host，再退回 apex / www。
 */
function certProbeHosts(c) {
  const out = [];
  const add = (h) => {
    const v = String(h || '').trim().toLowerCase();
    if (v && !out.includes(v)) out.push(v);
  };
  const wild = (c.hosts || []).filter((h) => h.startsWith('*.')).map((h) => h.slice(1));
  const exact = new Set((c.hosts || []).filter((h) => !h.startsWith('*.')).map((h) => String(h).toLowerCase()));
  const live = [];
  for (const r of (state.routes || [])) if (r && r.host) live.push(String(r.host));
  for (const t of (state.tunnels || [])) {
    try { live.push(new URL(t.publicUrl).hostname); } catch { /* publicUrl 可能是空 */ }
  }
  for (const h of live) {
    const lh = String(h).toLowerCase();
    if (exact.has(lh) || wild.some((s) => lh.endsWith(s))) add(lh);
  }
  for (const h of c.hosts || []) {
    if (h.startsWith('*.')) { add('www.' + h.slice(2)); add(h.slice(2)); }
    else add(h);
  }
  return out.slice(0, 4);
}

/** 这张 token 能看到的全部 zone（v0.29.164 多 zone 证书看门狗）。列不出来就退回 cf.zoneId。 */
async function zoneList() {
  const cf = state.settings.cf || {};
  const out = [];
  const seen = new Set();
  const add = (z) => {
    const id = String((z && z.id) || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ id, name: String((z && z.name) || '') });
  };
  try {
    const zl = await cfApi('/zones?per_page=50');
    for (const z of (Array.isArray(zl) ? zl : [])) add(z);
  } catch { /* 列不出来就只用 zoneId */ }
  if (cf.zoneId) add({ id: cf.zoneId, name: '' });
  return out;
}

async function collectCerts() {
  const zones = await zoneList();
  if (!zones.length) throw new Error('还没填 Zone ID（设置卡里点「验证 token」可以自动带出来）');
  const now = Date.now();
  const certs = [];
  for (const z of zones) {
    let packs = [];
    try { packs = await cfApi(`/zones/${z.id}/ssl/certificate_packs?status=all`); } catch { continue; } // 单张 zone 失败不影响别的
    for (const pk of (packs || [])) {
      const exp = Date.parse(pk.expires_on);
      certs.push({
        id: pk.id,
        zone: z.name || undefined,
        type: pk.type || 'universal',
        hosts: Array.isArray(pk.hosts) ? pk.hosts : [],
        status: pk.status || 'unknown',
        expiresOn: pk.expires_on || null,
        daysLeft: Number.isFinite(exp) ? Math.ceil((exp - now) / 86400000) : null,
      });
    }
  }
  // Cloudflare 对 Universal SSL 不返回 expires_on：对 daysLeft 未知的证书做 TLS 握手实测
  for (const c of certs) {
    if (c.daysLeft != null) continue;
    const hosts = certProbeHosts(c);
    if (!hosts.length) { c.tls = { ok: false, error: 'no host' }; continue; }
    if (Date.now() - _tlsCache.at > 6 * 3600e3) _tlsCache = { at: Date.now(), m: {} };
    const missing = hosts.filter((h) => !_tlsCache.m[h]);
    if (missing.length) await Promise.all(missing.map((h) => getCertExpiry(h).then((r) => { _tlsCache.m[h] = r; })));
    const t = hosts.map((h) => _tlsCache.m[h]).find((x) => x && x.ok) || _tlsCache.m[hosts[0]];
    if (t && t.ok && t.daysLeft != null) {
      c.daysLeft = t.daysLeft;
      c.expiresOn = c.expiresOn || t.validTo;
    }
    c.tls = t;
  }
  certs.sort((a, b) => (a.daysLeft == null ? 1 : b.daysLeft == null ? -1 : a.daysLeft - b.daysLeft));
  return certs;
}

/** 手填的域名到期表（实时换算剩余天数，所以改完立刻生效，不用等下一次检查） */
function domains() {
  const list = (state.settings && state.settings.domains) || [];
  return (Array.isArray(list) ? list : [])
    .map((d) => ({ host: String((d && d.host) || '').trim(), expiresOn: String((d && d.expiresOn) || '').trim() }))
    .filter((d) => d.host)
    .map((d) => ({ ...d, daysLeft: daysUntil(d.expiresOn) }));
}

/** 体检 / 监控页读这个：只读缓存，不发网络请求 */
function snapshot() {
  const c = readCache() || {};
  return {
    at: c.at || 0,
    nextAt: c.at ? c.at + TICK_MS : 0,
    certs: Array.isArray(c.certs) ? c.certs : [],
    error: c.error || null,
    domains: domains(),
    warnDays: WARN_DAYS,
    failDays: FAIL_DAYS,
  };
}

/** 最紧张的那张证书（没到期日的跳过） */
function worstCert(certs) {
  let worst = null;
  for (const c of certs || []) {
    if (c.daysLeft == null) continue;
    if (!worst || c.daysLeft < worst.daysLeft) worst = c;
  }
  return worst;
}

async function shout(snap) {
  const w = worstCert(snap.certs);
  if (w && w.daysLeft <= WARN_DAYS) {
    const hosts = (w.hosts || []).join(' / ') || '（未知域名）';
    const head = w.daysLeft < 0 ? `边缘证书已过期 ${Math.abs(w.daysLeft)} 天` : `边缘证书 ${w.daysLeft} 天后到期`;
    await notify('certExpiring', head, `${hosts}｜到期 ${w.expiresOn ? new Date(w.expiresOn).toLocaleString() : '（未知）'}｜Cloudflare 自动续期如果没跟上，需要在 SSL/TLS 里重新签发`, { cooldownSec: NOTIFY_COOLDOWN })
      .catch(() => {});
  }
  for (const d of snap.domains) {
    if (d.daysLeft == null || d.daysLeft > WARN_DAYS) continue;
    const head = d.daysLeft < 0 ? `域名 ${d.host} 已过期 ${Math.abs(d.daysLeft)} 天` : `域名 ${d.host} ${d.daysLeft} 天后到期`;
    await notify('domainExpiring', head, `注册到期日 ${d.expiresOn}｜到期没续费会被注册商删掉，DNS 与隧道会一起失效`, { cooldownSec: NOTIFY_COOLDOWN })
      .catch(() => {});
  }
}

/**
 * 查一次并落盘（opts.notify === false 时只记不发）
 * 拿不到 Cloudflare 凭据不算失败：域名那块还得照常比对
 */
async function check(opts = {}) {
  const out = { at: Date.now(), certs: [], error: null };
  try {
    out.certs = await collectCerts();
  } catch (e) {
    out.error = e.message;
  }
  writeCache({ at: out.at, certs: out.certs, error: out.error });
  const snap = snapshot();
  if (opts.notify !== false) {
    try { await shout(snap); } catch (e) { log('证书看门狗：发通知失败（' + e.message + '）', 'panel'); }
  }
  return snap;
}

/** leader 定时跑：默认 6 小时一次，进来先跑一遍 */
async function tick() {
  try {
    const snap = await check({ notify: true });
    const w = worstCert(snap.certs);
    const bad = snap.domains.filter((d) => d.daysLeft != null && d.daysLeft <= WARN_DAYS);
    log(`证书检查：${snap.certs.length} 张证书${w && w.daysLeft != null ? `（最近 ${w.daysLeft} 天）` : ''}${snap.error ? `｜Cloudflare 查询失败：${snap.error}` : ''}${bad.length ? `｜${bad.length} 个域名将到期` : ''}`, 'panel');
    return snap;
  } catch (e) {
    log('证书检查失败：' + e.message, 'panel');
    return null;
  }
}

/**
 * 「试自动查」：先问 Cloudflare registrar，再退到公开 RDAP。
 * 查不到就明说查不到（不返回一个假的到期日），让用户手填。
 */
// IANA 的 RDAP bootstrap：TLD → 该后缀的注册局 RDAP 根地址。
// 缓存 24 小时，并且落一份到 DATA_DIR（容器重启后不用再拉一次，也方便断网时兜底）。
const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json'; // require-check: ignore dns（这是 URL 路径，不是模块用法）
// 实测可用的注册商 RDAP（注册局那台经常 429，注册商这边反而稳）。顺序按常见程度排。
const REGISTRAR_RDAPS = [
  'https://rdap.spaceship.com/',
  'https://rdap.namecheap.com/',
  'https://rdap.godaddy.com/v1/',
  'https://rdap.dynadot.com/',
];
let _bootstrap = null;

function rdapBootstrapFile() {
  return path.join(DATA_DIR, 'rdap-bootstrap.json');
}

async function rdapBootstrap() {
  if (_bootstrap && Date.now() - _bootstrap.at < 24 * 3600e3) return _bootstrap.map || {};
  if (!_bootstrap) {
    try { _bootstrap = JSON.parse(fs.readFileSync(rdapBootstrapFile(), 'utf8')); } catch (e) { /* 还没缓存过 */ }
    if (_bootstrap && Date.now() - (_bootstrap.at || 0) < 24 * 3600e3) return _bootstrap.map || {};
  }
  try {
    const r = await fetch(BOOTSTRAP_URL, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('bootstrap HTTP ' + r.status);
    const j = await r.json();
    const map = {};
    for (const svc of j.services || []) {
      const urls = (svc[1] || []).filter((u) => /^https:\/\//.test(String(u)));
      for (const t of svc[0] || []) map[String(t).toLowerCase()] = urls;
    }
    _bootstrap = { at: Date.now(), map };
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(rdapBootstrapFile(), JSON.stringify(_bootstrap));
    } catch (e) { /* 落盘失败不影响这次查询 */ }
    return map;
  } catch (e) {
    log('RDAP bootstrap 拉取失败：' + e.message);
    return (_bootstrap && _bootstrap.map) || {};
  }
}

function rdapHost(u) {
  try { return new URL(u).host; } catch (e) { return String(u); }
}

/** 打一个 RDAP 查询地址，只取到期日。404/429/超时都不抛，交给调用方决定还试不试下一个。 */
async function rdapLookup(url) {
  try {
    const r = await fetch(url, {
      headers: { Accept: 'application/rdap+json', 'User-Agent': 'cf-tunnel-panel/0.29.89' },
      redirect: 'follow',
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return { status: r.status };
    const j = await r.json().catch(() => null);
    if (!j) return { status: r.status };
    // 注意：不同注册商的写法不一样，spaceship 给的是 "registrar expiration"，
    // 所以按子串匹配 expir，不能只认 'expiration'/'expiry' 两个精确值。
    const ev = (j.events || []).find((x) => x && /expir/i.test(String(x.eventAction || '')));
    return { status: r.status, expiresOn: ev && ev.eventDate ? String(ev.eventDate).slice(0, 10) : '' };
  } catch (e) {
    return { status: 0, error: e.message };
  }
}

async function probeDomain(host) {
  const h = String(host || '').trim().toLowerCase();
  if (!h) return { ok: false, error: '先填域名' };
  const cf = state.settings.cf || {};
  if (cf.accountId) {
    try {
      const list = await cfApi(`/accounts/${cf.accountId}/registrar/domains`);
      const hit = (Array.isArray(list) ? list : []).find((d) => String((d && d.name) || '').toLowerCase() === h);
      if (hit) {
        const v = hit.expires_at || hit.expiresAt || (hit.expiry && hit.expiry.expires_at) || null;
        if (v) return { ok: true, source: 'cloudflare', expiresOn: String(v).slice(0, 10) };
      }
    } catch (e) { /* 换 RDAP 再试 */ }
  }
  const tld = h.split('.').pop();
  const bases = [];
  try {
    const map = await rdapBootstrap();
    for (const b of map[tld] || []) bases.push(String(b).replace(/\/?$/, '/'));
  } catch (e) { /* bootstrap 拿不到就只用注册商列表兜底 */ }
  for (const b of REGISTRAR_RDAPS) if (!bases.includes(b)) bases.push(b);

  const tried = [];
  for (const base of bases) {
    const who = rdapHost(base).replace(/^rdap\./, '');
    const r = await rdapLookup(base + 'domain/' + encodeURIComponent(h));
    if (r.expiresOn) return { ok: true, source: 'rdap:' + who, expiresOn: r.expiresOn };
    if (r.status === 200) tried.push(who + ' 没给到期日');
    else if (r.status === 429) tried.push(who + ' 限流 429');
    else if (r.status === 404) tried.push(who + ' 不认这个域名');
    else if (r.status) tried.push(who + ' ' + r.status);
    else tried.push(who + ' 连不上');
  }
  return { ok: false, error: '自动查没查到（' + tried.slice(0, 3).join('；') + '）' };
}

module.exports = { WARN_DAYS, FAIL_DAYS, TICK_MS, check, collectCerts, daysUntil, domains, probeDomain, snapshot, tick, worstCert, zoneList };
