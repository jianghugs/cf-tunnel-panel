'use strict';
/**
 * /boot.js —— 首帧就绪脚本。
 *
 * 为什么它值得单独一个模块：它必须**先于样式表**加载（页面 head 里排在 app.css 前面），
 * 而且在第一次绘制之前就把 data-theme 贴到 <html> 上，否则浅色主题会闪一下深色。
 * CSP 不允许内联脚本，所以这十几行只能走外部文件。
 *
 * 内容三件事：
 *   1. 读 localStorage 的 cfp-theme / cfp-palette（v6 三配色），没有就给默认：
 *      浅色 + 青花。**不跟 prefers-color-scheme**——面板默认就是浅色青花，
 *      系统开暗色不该把首访页面翻黑；
 *   2. 写 window.__CFP_LANG（当前语言）；
 *   3. 写 window.__CFP_DICT（前端字典，供 app.js 的 dictLookup 查表）。
 */
const zlib = require('zlib');

const THEME_BOOT =
  'try{var d=document.documentElement;'
  + 'var t=localStorage.getItem("cfp-theme");'
  + 'if(t!=="light"&&t!=="dark")t="light";'
  + 'd.setAttribute("data-theme",t);'
  + 'var p=localStorage.getItem("cfp-palette");'
  + 'if(p!=="shuimo"&&p!=="songci")p="qinghua";'
  + 'd.setAttribute("data-palette",p);'
  // 浏览器地址栏颜色跟当前配色/深浅走（三套配色的浅/深 --bg 值）
  + 'var mc={qinghua:{light:"#fffef9",dark:"#0f1423"},shuimo:{light:"#f7f4ed",dark:"#36282b"},songci:{light:"#eef7f2",dark:"#15231b"}};'
  + 'var m=document.querySelector(\'meta[name="theme-color"]\');'
  + 'if(m)m.setAttribute("content",(mc[p]||mc.qinghua)[t]);'
  + '}catch(e){}';

/**
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {{lang: string, dict: string}} payload
 */
function serve(req, res, payload) {
  // 字典不在这里下发。它是一张 1014 条的「中文原文 → 英文」对照表（约 50KB，gzip 后 28KB），
  // 中文界面一条都用不上，而 /boot.js 每个页面都要拉一次、还是 no-store。
  // 英文用户改从 /dict.js 取（URL 带代码指纹，能缓存一年）。
  // 这一行把 /boot.js 从 ~68KB 降到 ~250 字节。
  const js = THEME_BOOT
    + `window.__CFP_LANG=${JSON.stringify(payload.lang)};window.__CFP_DICT={};`;
  const buf = Buffer.from(js);
  const ae = String(req.headers['accept-encoding'] || '');
  const gz = buf.length > 1024 && /gzip/.test(ae);
  const out = gz ? zlib.gzipSync(buf, { level: 6 }) : buf;
  const head = {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Accept-Encoding',
  };
  if (gz) head['Content-Encoding'] = 'gzip';
  head['Content-Length'] = out.length;
  res.writeHead(200, head);
  return res.end(out);
}

/**
 * /dict.js —— 前端「中文原文 → 英文」字典，只有英文界面会请求它。
 * 页面引它时带 ?v=<代码指纹>，内容随版本变、URL 也跟着变，所以给一年 immutable。
 */
function serveDict(req, res, payload) {
  const buf = Buffer.from(`window.__CFP_DICT=${payload.dict};`);
  const ae = String(req.headers['accept-encoding'] || '');
  const gz = buf.length > 1024 && /gzip/.test(ae);
  const out = gz ? zlib.gzipSync(buf, { level: 6 }) : buf;
  const head = {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Accept-Encoding',
  };
  if (gz) head['Content-Encoding'] = 'gzip';
  head['Content-Length'] = out.length;
  res.writeHead(200, head);
  return res.end(out);
}

module.exports = { serve, serveDict, THEME_BOOT };
