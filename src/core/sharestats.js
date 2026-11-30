'use strict';
/**
 * 一次性分享链接的访问统计（数据源 = Caddy 访问日志，只读现算，不落新文件）。
 *
 * 为什么不能走 simulateMatch：
 *   分享路由是 buildCaddyConfig() 按 state.shares 动态生成的（match 是 /s/<token> 与 /s/<token>/*），
 *   不在 state.routes 里，所以只能按 URI 前缀反查 token。
 * 为什么「日志里有、state 里没有」就是已过期：
 *   monitor.shareJanitor 每分钟把过期分享从 state 删掉，历史信息只剩日志。
 * 窗口限制：
 *   readLogText 只读当前 access.log 尾部 2MB + 最近 2 个 .log.gz，读不满时返回 partial=true。
 */
const { readLogText } = require('./insight');
const { stateProxy: state } = require('./state');

const PREFIX = '/s/';
const ACCESS_MARK = '"logger":"http.log.access';
const MAX_HOURS = 72;
const RECENT_MAX = 10;
const UA_MAX = 3;

/** 与 insight.forEachAccess 同款：逐段扫描，避免整段 split 出几万个字符串 */
function forEachAccess(text, fn) {
  let i = text.indexOf(ACCESS_MARK);
  while (i !== -1) {
    const s = text.lastIndexOf('\n', i) + 1;
    let e = text.indexOf('\n', i);
    if (e === -1) e = text.length;
    fn(text.slice(s, e));
    i = text.indexOf(ACCESS_MARK, e);
  }
}

/** /s/<token> 或 /s/<token>/sub → token；不是分享路径返回 null */
function tokenOf(uri) {
  if (typeof uri !== 'string' || uri.indexOf(PREFIX) !== 0) return null;
  let rest = uri.slice(PREFIX.length);
  const cut = rest.search(/[?#/]/);
  if (cut >= 0) rest = rest.slice(0, cut);
  if (!/^[\w-]{4,64}$/.test(rest)) return null;
  return rest;
}

function p2(n) { return String(n).padStart(2, '0'); }
function hhmm(ts) { return `${p2(new Date(ts).getHours())}:00`; }
function clock(ts) { const d = new Date(ts); return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; }
function human(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(2)} MB`;
}

function emptyAcc(keys) {
  return {
    hits: 0, bytes: 0, ips: new Set(), ua: new Map(), codes: new Map(),
    firstAt: 0, lastAt: 0, buckets: new Map(keys.map((k) => [k, 0])), recent: [],
  };
}

function collect(hours = 24) {
  const h = Math.max(1, Math.min(MAX_HOURS, Number(hours) || 24));
  const now = Date.now();
  const nowHour = new Date(now).setMinutes(0, 0, 0);   // 含当前这一小时
  const keys = [];
  for (let i = h - 1; i >= 0; i -= 1) keys.push(nowHour - i * 3600e3);
  const start = keys[0];
  const text = readLogText(start);
  if (text === null) {
    return {
      available: false, hours: h, keys: keys.map(hhmm), tokens: [],
      totals: { hits: 0, uniqIps: 0, tokens: 0, active: 0 }, partial: false,
    };
  }

  const acc = new Map();
  const get = (tk) => { if (!acc.has(tk)) acc.set(tk, emptyAcc(keys)); return acc.get(tk); };
  let earliest = 0;   // 日志里最早一行的时间：用来判断窗口是否被日志完整覆盖

  forEachAccess(text, (line) => {
    let o;
    try { o = JSON.parse(line); } catch { return; }
    const ts = Math.round(typeof o.ts === 'number' ? o.ts * 1000 : Date.parse(String(o.ts || '')));
    if (!Number.isFinite(ts)) return;
    if (!earliest || ts < earliest) earliest = ts;
    const rq = o.request || {};
    const tk = tokenOf(rq.uri || o.uri || '');
    if (!tk) return;
    if (ts < start) return;
    const a = get(tk);
    const code = Number(o.status || 0);
    const ip = String(rq.client_ip || rq.remote_ip || o.remote_ip || '-');
    const uaRaw = ((rq.headers || {})['User-Agent'] || [''])[0];
    const ua = String(uaRaw || '-').slice(0, 48);
    a.hits += 1;
    a.bytes += Number(o.size || 0);
    a.ips.add(ip);
    a.ua.set(ua, (a.ua.get(ua) || 0) + 1);
    a.codes.set(code, (a.codes.get(code) || 0) + 1);
    if (!a.firstAt || ts < a.firstAt) a.firstAt = ts;
    if (ts > a.lastAt) a.lastAt = ts;
    const k = new Date(ts).setMinutes(0, 0, 0);
    if (a.buckets.has(k)) a.buckets.set(k, a.buckets.get(k) + 1);
    if (a.recent.length < 200) a.recent.push({ at: ts, ip, ua, status: code, dur: Math.round((Number(o.duration) || 0) * 1000) });
  });

  const shares = new Map((state.shares || []).map((s) => [s.token, s]));
  const all = new Set([...shares.keys(), ...acc.keys()]);
  const now2 = Date.now();
  const tokens = [];
  for (const tk of all) {
    const s = shares.get(tk);
    const a = acc.get(tk) || emptyAcc(keys);
    const byStatus = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
    for (const [code, n] of a.codes) {
      const k = code >= 500 ? '5xx' : code >= 400 ? '4xx' : code >= 300 ? '3xx' : '2xx';
      byStatus[k] += n;
    }
    tokens.push({
      token: tk,
      short: tk.slice(0, 8),
      name: s ? s.name : '（已过期）',
      active: !!s,
      upstream: s ? s.upstream : '',
      expiresAt: s ? s.expiresAt : 0,
      leftSec: s ? Math.max(0, Math.round((s.expiresAt - now2) / 1000)) : 0,
      hits: a.hits,
      uniqIps: a.ips.size,
      bytes: a.bytes,
      sizeText: human(a.bytes),
      firstAt: a.firstAt,
      lastAt: a.lastAt,
      lastText: a.lastAt ? clock(a.lastAt) : '',
      byStatus,
      buckets: keys.map((k) => ({ hour: hhmm(k), n: a.buckets.get(k) || 0 })),
      uaTop: Array.from(a.ua.entries()).filter(([ua]) => ua && ua !== '-').sort((x, y) => y[1] - x[1]).slice(0, UA_MAX).map(([ua, n]) => ({ ua, n })),
      recent: a.recent.sort((x, y) => y.at - x.at).slice(0, RECENT_MAX)
        .map((r) => ({ at: clock(r.at), ip: r.ip, ua: r.ua, status: r.status, dur: r.dur })),
    });
  }
  tokens.sort((x, y) => (y.lastAt - x.lastAt) || (y.hits - x.hits));

  const ips = new Set();
  let hits = 0;
  for (const a of acc.values()) { hits += a.hits; for (const ip of a.ips) ips.add(ip); }
  return {
    available: true,
    hours: h,
    keys: keys.map(hhmm),
    tokens,
    totals: { hits, uniqIps: ips.size, tokens: tokens.length, active: tokens.filter((t) => t.active).length },
    // partial = 日志没能覆盖整个窗口（最早一行比窗口起点还晚 1 分钟以上），
    // 而不是「日志文件很大」—— 大文件也只读尾部 2MB，但尾部通常已覆盖窗口。
    partial: !!(earliest && earliest > start + 60000),
  };
}

module.exports = { collect, tokenOf };
