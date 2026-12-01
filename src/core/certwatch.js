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
 * RDAP 是公开退路，但 rdap.org 对同一 IP 限流很凶（实测 429/403），rdap.nic.shop 也不通，
 * 面板容器里又没有 whois 客户端。所以这块老老实实做成「手填到期日 + 每天比对提醒」，
 * 不假装能自动查——填一次管一年，比给个查不到就沉默的按钮强。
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

async function collectCerts() {
  const cf = state.settings.cf || {};
  if (!cf.zoneId) throw new Error('还没填 Zone ID（设置卡里点「验证 token」可以自动带出来）');
  const packs = await cfApi(`/zones/${cf.zoneId}/ssl/certificate_packs?status=all`);
  const now = Date.now();
  const certs = (packs || []).map((pk) => {
    const exp = Date.parse(pk.expires_on);
    return {
      id: pk.id,
      type: pk.type || 'universal',
      hosts: Array.isArray(pk.hosts) ? pk.hosts : [],
      status: pk.status || 'unknown',
      expiresOn: pk.expires_on || null,
      daysLeft: Number.isFinite(exp) ? Math.ceil((exp - now) / 86400000) : null,
    };
  });
  // Cloudflare 对 Universal SSL 不返回 expires_on：对 daysLeft 未知的证书做 TLS 握手实测
  for (const c of certs) {
    if (c.daysLeft != null) continue;
    const hosts = [];
    for (const h of c.hosts || []) {
      if (h.startsWith('*.')) { hosts.push('www.' + h.slice(2)); hosts.push(h.slice(2)); }
      else { hosts.push(h); }
      if (hosts.length >= 3) break;
    }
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
  try {
    const r = await fetch(`https://rdap.org/domain/${encodeURIComponent(h)}`, {
      headers: { Accept: 'application/rdap+json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return { ok: false, error: `RDAP 返回 ${r.status}（限流或该后缀不支持 RDAP），请手动填` };
    const j = await r.json();
    const ev = (j.events || []).find((x) => x && (x.eventAction === 'expiration' || x.eventAction === 'expiry'));
    if (ev && ev.eventDate) return { ok: true, source: 'rdap', expiresOn: String(ev.eventDate).slice(0, 10) };
    return { ok: false, error: 'RDAP 没给到期日（有些注册局不给），请手动填' };
  } catch (e) {
    return { ok: false, error: '查不到：' + e.message + '（请手动填）' };
  }
}

module.exports = { WARN_DAYS, FAIL_DAYS, TICK_MS, check, collectCerts, daysUntil, domains, probeDomain, snapshot, tick, worstCert };
