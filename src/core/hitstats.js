'use strict';
/**
 * 规则命中统计的小时级持久化（v0.29.86）
 *
 * 为什么要有这个：Caddy 的 access.log 按大小轮转（roll_size_mb: 10 / roll_keep: 3），
 * 实测只能回溯 2~3 天；而「哪条规则在吃流量」这件事用户想看 7 天。
 * 日志一滚掉那段历史就永久没了，所以 leader 每分钟把 access.log 的**新增部分**
 * 压成「每小时 × 每条规则」的计数落盘（data/stats/hits-YYYY-MM-DD.json），
 * 之后 7 天口径直接读这份聚合，不再依赖日志还在不在。
 *
 * 明确的取舍：聚合只留计数（总量 / 4xx / 5xx），**不留延迟明细**。
 * 所以 7 天口径的 P50/P95 是空的（前端显示「—」），要延迟就看 3 天以内（直接读日志）。
 * 这不是偷懒：延迟是逐请求的浮点数，按小时聚合要么存全部样本（体积爆炸），
 * 要么只能存个近似值（P95 近似值还不如不给，容易让人拿它做判断）。
 *
 * 增量读取的做法：记一个字节游标（cursor.json 里的 file 存 inode、size 存读到的偏移），
 * 每分钟只读游标之后的字节；只消费到最后一个完整行，避免半行被解析两次。
 * 轮转识别：inode 变了、或者文件比游标短 → 从新文件开头算起（老文件已经不在这个路径上，
 * 只能接受这段缺口 —— 反正它迟早要滚掉，而且一次 tick 只有一分钟的量）。
 *
 * 谁写：只有 leader（在 startLeaderWork 里挂 tick）。多实例同时写同一天的 JSON 会互相覆盖。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const { ACCESS_LOG_FILE, DATA_DIR } = require('./paths');
const _state = require('./state');
const state = _state.stateProxy;
const insight = require('./insight');

const HOUR = 3600 * 1000;
const RETAIN_DAYS = 30;               // 聚合保留天数（用户选的口径）
const MAX_HOURS = 168;                // 对外最多给 7 天
const MAX_TICK_BYTES = 2 * 1024 * 1024;   // 一次 tick 最多消化 2MB（约 0.5 秒），剩下的下一分钟继续
const BACKFILL_BYTES = 2 * 1024 * 1024;   // 首次运行回填：当前日志尾部
const BACKFILL_GZ = 2;                // 首次运行回填：最近两个 .gz

let dir = null;
let cursorFile = null;
let cursor = { file: '', size: 0, at: 0 };
const dayCache = new Map();
let lastErr = '';
let lastTick = null;

const pad2 = (n) => (n < 10 ? '0' + n : String(n));
function dayKey(ms) { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function hourKey(ms) { return new Date(ms).setMinutes(0, 0, 0); }
function dayFile(day) { return path.join(dir, `hits-${day}.json`); }

function ensure() {
  if (dir) return true;
  try {
    dir = path.join(DATA_DIR, 'stats');
    fs.mkdirSync(dir, { recursive: true });
    cursorFile = path.join(dir, 'cursor.json');
    try {
      const c = JSON.parse(fs.readFileSync(cursorFile, 'utf8'));
      cursor = { file: String((c && c.file) || ''), size: Number((c && c.size) || 0), at: Number((c && c.at) || 0) };
    } catch { cursor = { file: '', size: 0, at: 0 }; }
    return true;
  } catch (e) {
    dir = null;
    lastErr = e.message;
    return false;
  }
}

function loadDay(day) {
  if (dayCache.has(day)) return dayCache.get(day);
  let o = { v: 1, day, hours: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(dayFile(day), 'utf8'));
    if (raw && raw.hours && typeof raw.hours === 'object') o = raw;
  } catch { /* 没有或坏了就从空白开始（宁可少一天，也不要抛给调用方） */ }
  dayCache.set(day, o);
  return o;
}

function saveDay(day) {
  const o = dayCache.get(day);
  if (!o) return;
  try {
    const f = dayFile(day);
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(o));
    fs.renameSync(tmp, f);
  } catch (e) { lastErr = e.message; }
}

function bucketOf(day, hk) {
  const o = loadDay(day);
  const k = String(hk);
  let b = o.hours[k];
  if (!b) { b = { t: hk, tot: 0, e4: 0, e5: 0, r: {} }; o.hours[k] = b; }
  return b;
}

function bumpR(b, key, name, p, code) {
  let r = b.r[key];
  if (!r) { r = { c: 0, e4: 0, e5: 0, n: name, p }; b.r[key] = r; }
  r.c += 1;
  if (code >= 500) r.e5 += 1; else if (code >= 400) r.e4 += 1;
  if (name && r.n !== name) r.n = name;
}

/** 把一段日志文本压进当天/小时的桶里，touched 收集被改动的日期（最后统一落盘） */
function ingestText(text, touched) {
  // 用 insight.forEachAccess 挑出访问行：它按 Caddy 的访问日志 logger 标记定位，
  // 和趋势图用的是同一套判定，省得两边对「什么算一次访问」各说各话。
  insight.forEachAccess(text, (line) => ingestLine(line, touched));
}

function ingestLine(line, touched) {
  const now = Date.now();
  let o;
  try { o = JSON.parse(line); } catch { return; }
  const ts = typeof o.ts === 'number' ? o.ts * 1000 : Date.parse(String(o.ts || ''));
  if (!Number.isFinite(ts) || ts <= 0) return;
  if (ts > now + HOUR) return;                       // 时钟乱跳的行不计，免得污染将来的桶
  const hk = hourKey(ts);
  const day = dayKey(hk);
  const b = bucketOf(day, hk);
  const req = o.request || {};
  const uri = String(o.uri || req.uri || '/').split('?')[0];
  const host = String(o.host || req.host || '').split(':')[0];
  const method = String(o.method || req.method || 'GET').toUpperCase();
  const code = Number(o.status) || 0;
  b.tot += 1;
  if (code >= 500) b.e5 += 1; else if (code >= 400) b.e4 += 1;
  touched.add(day);
  // 一次性分享的路由是运行时生成的，不在 state.routes 里，simulateMatch 认不出，
  // 不单独归组的话它们全会被算成「未匹配」，让未命中数虚高（日志版也是这么处理的）。
  if (/^\/s\/[\w-]+(?:\/|$)/.test(uri)) { bumpR(b, '#share', '一次性分享', '/s/*', code); return; }
  let key = '', name = '', p = '';
  try {
    const m = insight.simulateMatch(uri, host, method);
    if (m && m.rule) { key = String(m.rule.id || m.rule.name || ''); name = String(m.rule.name || ''); p = String(m.rule.path || ''); }
  } catch { /* 匹配失败按未命中算 */ }
  if (!key) { bumpR(b, '#un', '(未匹配规则)', '', code); return; }
  bumpR(b, key, name, p, code);
}

/** 从 offset 读 len 字节，只消费到最后一个完整行 */
function readFrom(offset, len) {
  if (len <= 0) return { text: '', consumed: 0 };
  let fd;
  try {
    fd = fs.openSync(ACCESS_LOG_FILE, 'r');
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, offset);
    const text = buf.slice(0, n).toString('utf8');
    const cut = text.lastIndexOf('\n');
    if (cut < 0) return { text: '', consumed: 0 };
    return { text: text.slice(0, cut + 1), consumed: Buffer.byteLength(text.slice(0, cut + 1), 'utf8') };
  } catch {
    return { text: '', consumed: 0 };
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}

function backfillGz(touched) {
  const base = path.dirname(ACCESS_LOG_FILE);
  let names = [];
  try { names = fs.readdirSync(base); } catch { return; }
  // Caddy 的轮转名是 access-<时间戳>-size.log.gz（不是 access.log.1.gz），按 mtime 取最近几个。
  // 实测这台机器只留 3 个（roll_keep: 3），最早的能追到 11-25，所以首次回填能拿到近几天。
  const cands = names
    .filter((n) => /^access.*\.log\.gz$/.test(n))
    .map((n) => { const f = path.join(base, n); let m = 0; try { m = fs.statSync(f).mtimeMs; } catch {} return { f, m }; })
    .sort((a, b) => b.m - a.m)
    .slice(0, BACKFILL_GZ)
    .reverse();
  for (const c of cands) {
    try {
      const buf = zlib.gunzipSync(fs.readFileSync(c.f));
      if (buf.length > 64 * 1024 * 1024) continue;    // 单档解压超过 64MB 就别硬啃了
      ingestText(buf.toString('utf8'), touched);
    } catch { /* 坏档/半档跳过 */ }
  }
}

function writeCursor(file, size) {
  cursor = { file: String(file || ''), size: Number(size) || 0, at: Date.now() };
  try { fs.writeFileSync(cursorFile, JSON.stringify(cursor)); } catch { /* 下次重来 */ }
}

/** 超期文件清掉：只留 RETAIN_DAYS 天 */
function cleanup() {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  const keepFrom = dayKey(Date.now() - (RETAIN_DAYS - 1) * 24 * HOUR);
  for (const n of names) {
    const m = /^hits-(\d{4}-\d{2}-\d{2})\.json$/.exec(n);
    if (!m) continue;
    if (m[1] < keepFrom) {
      try { fs.unlinkSync(path.join(dir, n)); } catch {}
      dayCache.delete(m[1]);
    }
  }
}

/** 每分钟调一次（只该由 leader 调） */
function tick() {
  if (!ensure()) return { ok: false, error: lastErr, ingested: 0 };
  let st;
  try { st = fs.statSync(ACCESS_LOG_FILE); } catch { return { ok: true, ingested: 0, note: '还没有访问日志' }; }
  const ino = String(st.ino || st.size);
  const size = st.size;
  const touched = new Set();
  let mode = '';

  if (!cursor.file) {
    // 第一次跑：没有游标 → 回填一段，让 7 天图一开始就有东西看
    mode = 'backfill';
    const n = Math.min(size, BACKFILL_BYTES);
    ingestText(readFrom(size - n, n).text, touched);
    backfillGz(touched);
    writeCursor(ino, size);
  } else if (cursor.file !== ino || size < cursor.size) {
    // 轮转过（inode 变了）或被截断：老文件已经不在这个路径上，只能从新文件开头算
    mode = 'rotate';
    const r = readFrom(0, Math.min(size, MAX_TICK_BYTES));
    ingestText(r.text, touched);
    writeCursor(ino, r.consumed);
  } else if (size > cursor.size) {
    mode = 'append';
    const r = readFrom(cursor.size, Math.min(size - cursor.size, MAX_TICK_BYTES));
    ingestText(r.text, touched);
    writeCursor(ino, cursor.size + r.consumed);
  }

  for (const day of touched) saveDay(day);
  cleanup();
  lastTick = { at: Date.now(), mode, days: touched.size };
  return { ok: true, mode, days: touched.size };
}

/* ---------------- 读口径 ---------------- */

function getBucket(hk) {
  if (!ensure()) return null;
  const o = loadDay(dayKey(hk));
  return o.hours[String(hk)] || null;
}

function keysBack(hours) {
  const h = Math.max(1, Math.min(MAX_HOURS, Number(hours) || 12));
  const nowHour = hourKey(Date.now());
  const keys = [];
  for (let i = h - 1; i >= 0; i -= 1) keys.push(nowHour - i * HOUR);
  return { h, keys };
}

/** /api/traffic 的 7 天口径：与日志版同样的 {available,hours,buckets} */
function hourBuckets(hours) {
  const { h, keys } = keysBack(hours);
  const buckets = keys.map((k) => {
    const b = getBucket(k);
    const total = b ? b.tot : 0;
    const err = b ? (b.e4 + b.e5) : 0;
    return { t: k, total, ok: Math.max(0, total - err), err };
  });
  return { available: true, hours: h, buckets, keys };
}

/** /api/traffic/paths 的 7 天口径：与日志版同样的 groups/keys/unmatched */
function pathGroups(hours, top) {
  const { h, keys } = keysBack(hours);
  const n = Math.max(1, Math.min(8, Number(top) || 4));
  const groups = new Map();
  let un = { total: 0, err: 0 };

  for (const k of keys) {
    const b = getBucket(k);
    if (!b || !b.r) continue;
    for (const [key, r] of Object.entries(b.r)) {
      if (key === '#un') { un.total += r.c; un.err += r.e4 + r.e5; continue; }
      let g = groups.get(key);
      if (!g) {
        const live = (state.routes || []).find((x) => x.id === key);
        g = {
          id: key === '#share' ? '' : key,
          name: (live && (live.name || live.path)) || r.n || key,
          path: (live && live.path) || r.p || '',
          tunnelId: (live && live.tunnelId) || '',
          total: 0, ok: 0, err: 0,
          buckets: new Map(keys.map((kk) => [kk, { t: kk, total: 0, err: 0 }])),
        };
        groups.set(key, g);
      }
      const e = r.e4 + r.e5;
      g.total += r.c;
      g.err += e;
      g.ok += Math.max(0, r.c - e);
      const bk = g.buckets.get(k);
      if (bk) { bk.total += r.c; bk.err += e; }
    }
  }

  const list = [...groups.values()]
    .sort((a, b) => b.total - a.total)
    .slice(0, n)
    .map((g) => ({ id: g.id, name: g.name, path: g.path, tunnelId: g.tunnelId, total: g.total, ok: g.ok, err: g.err, buckets: keys.map((k) => g.buckets.get(k)) }));
  return { available: true, hours: h, groups: list, keys, unmatched: un, agg: true };
}

/** /api/routes/stats 的 7 天口径：计数准确，延迟字段为 null（前端显示「—」） */
function ruleStats(hours) {
  const { h, keys } = keysBack(hours);
  const acc = new Map();
  const un = { count: 0, s4: 0, s5: 0 };
  for (const k of keys) {
    const b = getBucket(k);
    if (!b || !b.r) continue;
    for (const [key, r] of Object.entries(b.r)) {
      if (key === '#un') { un.count += r.c; un.s4 += r.e4; un.s5 += r.e5; continue; }
      if (key === '#share') continue;
      let a = acc.get(key);
      if (!a) { a = { c: 0, e4: 0, e5: 0, n: r.n, p: r.p }; acc.set(key, a); }
      a.c += r.c; a.e4 += r.e4; a.e5 += r.e5;
      if (r.n) a.n = r.n;
    }
  }
  const list = [...acc.entries()].map(([id, a]) => {
    const live = (state.routes || []).find((x) => x.id === id);
    return {
      index: -1, id,
      name: (live && (live.name || live.path)) || a.n || id,
      path: (live && live.path) || a.p || '',
      host: (live && live.host) || '',
      tunnelId: (live && live.tunnelId) || '',
      count: a.c,
      ok: Math.max(0, a.c - a.e4 - a.e5),
      err4: a.e4, err5: a.e5, upgraded: 0,
      errRate: a.c ? Math.round(((a.e4 + a.e5) / a.c) * 1000) / 10 : 0,
      // 聚合不保留延迟明细：给 null 而不是 0，前端才知道该显示「—」
      p50: null, p95: null, max: null, avg: null, bytes: null,
    };
  }).sort((x, y) => y.count - x.count);
  return {
    available: true, sampled: 0, totalRoutes: (state.routes || []).length,
    hours: h, unmatched: un, routes: list, agg: true,
    note: '小时聚合（不保留延迟明细）',
  };
}

/** 自检/诊断用 */
function stats() {
  let files = 0;
  let bytes = 0;
  try {
    for (const n of fs.readdirSync(dir || '')) {
      if (!/^hits-\d{4}-\d{2}-\d{2}\.json$/.test(n)) continue;
      files += 1;
      try { bytes += fs.statSync(path.join(dir, n)).size; } catch {}
    }
  } catch {}
  const days = [...dayCache.keys()].sort();
  return {
    ok: !!dir, dir, files, bytes, retainDays: RETAIN_DAYS,
    cursor, lastTick, lastErr,
    earliest: days[0] || '', latest: days[days.length - 1] || '',
  };
}

module.exports = { init: ensure, tick, hourBuckets, pathGroups, ruleStats, stats, RETAIN_DAYS, MAX_HOURS };
