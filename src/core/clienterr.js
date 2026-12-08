'use strict';
/**
 * 浏览器端错误收集（v0.29.148）
 *
 * 为什么要有：面板的报错原来只存在于「用户看到的那个页面」里 —— 前端出异常时
 * 服务端日志、审计、通知全都是干净的，排查只能靠用户口述「刚才点了没反应」。
 * 这个模块把前端异常落到 data/logs/client-errors.log，让「看不见」变成「查得到」。
 *
 * 边界（刻意保守）：
 *   - 端点免登录（登录页自己也可能崩，崩了才最需要日志），所以必须限速：
 *     每 IP 每分钟最多 10 条，全局每分钟最多 120 条，超了直接丢。
 *   - 落盘前脱敏：32 位以上十六进制、cfp_ 令牌、?token=/?key= 之类的值、
 *     分享路径 /s/<token> 一律替换掉 —— 错误日志不能变成第二个泄密面。
 *   - 文件超过 400KB 就只留最后 150 行（错误风暴时不能把磁盘写满）。
 */

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');

const LOG_DIR = path.join(DATA_DIR, 'logs');
const FILE = path.join(LOG_DIR, 'client-errors.log');
const FILE_MAX = 400 * 1024;
const KEEP_LINES = 150;
const PER_IP_MIN = 10;
const GLOBAL_MIN = 120;

const hits = new Map();   // ip -> { n, t }
let globalWindow = { n: 0, t: Date.now() };

/** 把可能带凭据的片段换成占位符 */
function scrub(s, max) {
  let t = String(s == null ? '' : s).slice(0, max || 500);
  t = t.replace(/\b[a-f0-9]{32,}\b/gi, '<hex>');
  t = t.replace(/cfp_[A-Za-z0-9_-]{6,}/g, 'cfp_<redacted>');
  t = t.replace(/([\s?&](?:key|token|secret|code|pass|password|auth)[^=&\s]*=)[^&\s]+/gi, '$1<redacted>');
  t = t.replace(/\/s\/[A-Za-z0-9_-]{6,}/g, '/s/<token>');
  t = t.replace(/([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, '<mail>');
  return t;
}

function allowed(ip) {
  const now = Date.now();
  if (now - globalWindow.t > 60000) globalWindow = { n: 0, t: now };
  globalWindow.n += 1;
  if (globalWindow.n > GLOBAL_MIN) return false;
  const rec = hits.get(ip) || { n: 0, t: now };
  if (now - rec.t > 60000) { rec.n = 0; rec.t = now; }
  rec.n += 1;
  hits.set(ip, rec);
  if (hits.size > 2000) hits.clear();   // 防内存被伪造 IP 撑爆
  return rec.n <= PER_IP_MIN;
}

function trim() {
  try {
    if (fs.statSync(FILE).size <= FILE_MAX) return;
    const lines = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean);
    fs.writeFileSync(FILE, lines.slice(-KEEP_LINES).join('\n') + '\n');
  } catch (e) { /* 文件还不存在，无需处理 */ }
}

/** 记一条前端错误；返回 { ok, dropped? } */
function note(x, ip) {
  const item = {
    t: Date.now(),
    ip: scrub(ip, 64),
    message: scrub(x && x.message, 300),
    source: scrub(x && x.source, 240),
    stack: scrub(x && x.stack, 1200),
    url: scrub(x && x.url, 200),
    code: scrub(x && x.code, 32),
    ua: scrub(x && x.ua, 200),
  };
  if (!allowed(item.ip)) return { ok: false, dropped: true };
  try {
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(FILE, JSON.stringify(item) + '\n');
    trim();
  } catch (e) { /* 落盘失败不影响请求本身 */ }
  return { ok: true };
}

/** 读最近 n 条（新的在前） */
function list(n) {
  const want = Math.max(1, Math.min(Number(n) || 50, 200));
  let lines = [];
  try { lines = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean); } catch (e) { return []; }
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < want; i -= 1) {
    try { out.push(JSON.parse(lines[i])); } catch (e) { /* 跳过坏行 */ }
  }
  return out;
}

/** 统计条数（默认最近 24 小时） */
function count(ms) {
  const since = Date.now() - (Number(ms) || 24 * 3600 * 1000);
  return list(200).filter((x) => (x.t || 0) >= since).length;
}

module.exports = { note, list, count, scrub, FILE };
