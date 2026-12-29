'use strict';
/**
 * 封禁看板的「近 24h 请求量」统计。
 *
 * 旧实现只读 access.log 末尾 2MB：日志约 12MB/天时，这只能覆盖最近 2~3 小时，
 * 看板却标着「近 24h 请求量」，会严重少算。现在改为流式扫描：
 *   - 当前 access.log 全量（只在有封禁条目时扫，扫描本身不把整文件读进内存）；
 *   - 轮转出来的 access-*.log.gz 中，轮转时间落在 24h 窗口内的那些（先解压再逐行喂）。
 * 仍然先用「行里是否出现待查 IP」做预过滤，只对可能命中的行做 JSON.parse；
 * 最后按日志里的 client_ip（受信代理算出的真实访客 IP）精确比对，避免 1.2.3.4 误中 1.2.3.45。
 * 结果短缓存：观测页每 20 秒轮询一次，多个标签页/短时间重复请求不必重复扫日志。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const { ACCESS_LOG_FILE } = require('./paths');
// require-check: ignore http（下面只按字符串匹配 Caddy 的 logger 名 "http.log.access"，并不使用 http 模块）

const WINDOW_MS = 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 30000;
const CACHE_MAX = 8;
const _cache = new Map();
// 轮转档读完就不可变：按文件指纹记住每个 IP 的请求时间戳，后续只做窗口计数，不再反复解压 100MB。
const GZ_INDEX_MAX = 16;
const _gzIndex = new Map();

/** 逐行读完一个流；文件不存在、半行、gzip 截断都只结束本次扫描，不抛给调用方。 */
function _scanStream(stream, onLine) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    rl.on('line', (line) => { try { onLine(line); } catch { /* 单行异常不影响整次统计 */ } });
    rl.on('close', done);
    rl.on('error', done);
    stream.on('error', () => { try { rl.close(); } catch { /* ignore */ } done(); });
  });
}

function _scanPlain(file, onLine) {
  return _scanStream(fs.createReadStream(file, { encoding: 'utf8' }), onLine);
}

function _scanGzip(file, onLine) {
  const src = fs.createReadStream(file);
  const gunzip = zlib.createGunzip();
  src.on('error', (e) => gunzip.destroy(e));
  return _scanStream(src.pipe(gunzip), onLine);
}

/**
 * 从行首快速抠出 ts（Caddy 的 access 行固定是 {"level":...,"ts":<epoch 秒>,...}）。
 * 只为在整行 JSON.parse 之前把明显早于 24h 窗口/别家的记录扔掉——轮转档里几十万字节一行，
 * 94% 是几天前的旧记录，全量 parse 纯属浪费。抠不出来（格式变了）就返回 0，回退到完整解析。
 */
function _quickTsMs(line) {
  const m = /"ts":\s*("(?:[^"\\]|\\.)*"|-?[0-9.]+(?:[eE][+-]?\d+)?)/.exec(line.slice(0, 160));
  if (!m) return 0;
  if (m[1][0] === '"') return Date.parse(m[1].slice(1, -1)) || 0;
  return Number(m[1]) * 1000 || 0;
}

/** 下界：第一个 >= v 的下标（arr 为按时间顺序 push 的时间戳） */
function _lowerBound(arr, v) {
  let lo = 0; let hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; }
  return lo;
}

/** 解压一个轮转档，建立「IP -> 时间戳列表」索引；只保留建立时仍在 24h 窗口内的记录。 */
async function _indexGzip(file, since) {
  const times = new Map();
  await _scanGzip(file, (line) => {
    if (!line || line.length < 20) return;
    const qts = _quickTsMs(line);
    if (qts && qts < since) return;
    let o;
    try { o = JSON.parse(line); } catch { return; }
    if (!String(o.logger || '').includes('http.log.access')) return;
    const ts = typeof o.ts === 'number' ? o.ts * 1000 : Date.parse(String(o.ts || ''));
    if (!ts || ts < since) return;
    const rq = o.request || {};
    const cip = String(o.client_ip || rq.client_ip || rq.remote_ip || '').trim();
    if (!cip) return;
    let arr = times.get(cip);
    if (!arr) { arr = []; times.set(cip, arr); }
    arr.push(ts);
  });
  return times;
}

/**
 * @param {string[]} ips 待统计的 IP（封禁条目的地址部分）
 * @param {{now?:number, ttlMs?:number, logFile?:string}} [opts]
 * @returns {Promise<Map<string,{total24h:number,lastTs:number}>>}
 */
async function collectBanStats(ips, opts = {}) {
  const now = Number(opts.now) || Date.now();
  const ttlMs = opts.ttlMs === undefined ? CACHE_TTL_MS : Number(opts.ttlMs);
  const logFile = opts.logFile || ACCESS_LOG_FILE;
  const uniq = [...new Set((Array.isArray(ips) ? ips : [])
    .map((x) => String(x || '').trim()).filter(Boolean))].sort();
  const stats = new Map(uniq.map((ip) => [ip, { total24h: 0, lastTs: 0 }]));
  if (!uniq.length) return stats;

  const cacheKey = logFile + '|' + uniq.join(',');
  const hit = _cache.get(cacheKey);
  if (ttlMs > 0 && hit && Date.now() - hit.at < ttlMs) return hit.stats;

  const since = now - WINDOW_MS;
  const wanted = new Set(uniq);
  // 预过滤直接找 Caddy JSON 里的真实来源字段 `"client_ip":"<ip>"`（不是拿 IP 在整行里乱找：
  // 上游的 Authorization 等头部有时也带 IP，整行匹配会让 3 万行里的 2.5 万行都进 JSON.parse）。
  // Caddy 2.11.9 的访问日志每条都有 request.client_ip；没有这个字段的行后面解析时也会被丢弃。
  const needles = uniq.map((ip) => '"client_ip":"' + ip + '"');
  const onLine = (line) => {
    if (!line || line.length < 20) return;
    let maybe = false;
    for (const nd of needles) { if (line.includes(nd)) { maybe = true; break; } }
    if (!maybe) return;
    const qts = _quickTsMs(line);
    if (qts && qts < since) return;
    let o;
    try { o = JSON.parse(line); } catch { return; }
    if (!String(o.logger || '').includes('http.log.access')) return;
    const ts = typeof o.ts === 'number' ? o.ts * 1000 : Date.parse(String(o.ts || ''));
    if (!ts || ts < since) return;
    const rq = o.request || {};
    const cip = String(o.client_ip || rq.client_ip || rq.remote_ip || '').trim();
    if (!wanted.has(cip)) return;
    const st = stats.get(cip);
    st.total24h += 1;
    if (ts > st.lastTs) st.lastTs = ts;
  };

  try { await _scanPlain(logFile, onLine); } catch { /* 当前文件不存在/读不了：继续看轮转文件 */ }

  try {
    const dir = path.dirname(logFile);
    const base = path.basename(logFile, '.log');
    const rotated = fs.readdirSync(dir)
      .filter((f) => f.startsWith(base + '-') && f.endsWith('.log.gz'))
      .map((f) => { const full = path.join(dir, f); let mt = 0; let size = 0; try { const st = fs.statSync(full); mt = st.mtimeMs; size = st.size; } catch { /* 文件刚被清理 */ } return { full, mt, size }; })
      .filter((x) => x.mt >= since)
      .sort((a, b) => a.full.localeCompare(b.full));
    for (const r of rotated) {
      const idxKey = r.full + '|' + r.mt + '|' + r.size;
      let times = _gzIndex.get(idxKey);
      if (!times) {
        try { times = await _indexGzip(r.full, since); } catch { continue; /* 坏档/写了一半：跳过这个档案 */ }
        _gzIndex.set(idxKey, times);
        if (_gzIndex.size > GZ_INDEX_MAX) _gzIndex.delete(_gzIndex.keys().next().value);
      }
      for (const ip of uniq) {
        const arr = times.get(ip);
        if (!arr || !arr.length) continue;
        const pos = _lowerBound(arr, since);            // 档案是老的，窗口在往前走：只数仍在 24h 内的
        const n = arr.length - pos;
        if (!n) continue;
        const st = stats.get(ip);
        st.total24h += n;
        const last = arr[arr.length - 1];
        if (last > st.lastTs) st.lastTs = last;
      }
    }
  } catch { /* 日志目录读不了 */ }

  _cache.set(cacheKey, { at: Date.now(), stats });
  if (_cache.size > CACHE_MAX) _cache.delete(_cache.keys().next().value);
  return stats;
}

module.exports = { collectBanStats, WINDOW_MS, CACHE_TTL_MS };
