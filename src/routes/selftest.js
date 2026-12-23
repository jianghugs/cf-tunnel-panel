'use strict';
/**
 * 面板自测与日志下载（v0.29.148，从 shares.js 搬出）
 *
 * 为什么搬：这三个端点（WS 自测 / 本机 Caddy 请求测试 / 日志下载）原来塞在
 * shares.js 里，和「一次性分享链接」毫无关系 —— 查 WS 自测找不到文件，
 * 改分享却能看见一堆自测代码。拆开后职责单一，行为逐行未变。
 *
 * 注意 /api/curl 只打「本机 Caddy」：它内部调 curlSelf()，路径拼在
 * http://127.0.0.1:<caddyListen> 之后，不接受任意 URL，不是 SSRF 出口。
 */
const {
  log,
  logs,
  readBody,
  sendJson,
  state,
  curlSelf,
  wsProbe,
} = require('./_deps');

async function handle(p, req, res) {
  // ---- WebSocket 自测（只看本机 Caddy 能不能升到 101）
  if (p === '/api/ws-test' && req.method === 'POST') {
    const body = await readBody(req);
    const caddyPort = (String((state.settings || {}).caddyListen || ':8080').split(':').pop() || '8080');
    // path 必须先归一成以 / 开头：`@evil.com/x` 拼上去会变成 http://127.0.0.1:8080@evil.com/x，
    // URL 解析出来 hostname 是 evil.com —— 变成只读账号也能打的 SSRF 出口。
    const raw = String(body.path || '/').trim();
    const sp = raw.startsWith('/') ? raw : '/' + raw;
    const target = `http://127.0.0.1:${caddyPort}${sp}`;
    const r = await wsProbe(target, body.host ? String(body.host).trim() : `127.0.0.1:${caddyPort}`);
    log(`WS 自测 ${sp} → ${r.ok ? '可升级（101）' : r.error}`, 'panel');
    return sendJson(res, 200, { ok: !!r.ok, target, ...r });
  }

  // ---- 面板内 curl 测试器（只打本机 Caddy，安全）
  if (p === '/api/curl' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, await curlSelf(body.path || '/'));
  }

  // ---- 日志下载
  if (p === '/api/logs/download' && req.method === 'GET') {
    const text = logs.map((l) => `[${new Date(l.t || Date.now()).toISOString()}] (${l.source}) ${l.line}`).join('\n');
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="cf-tunnel-panel-log-${Date.now()}.txt"`,
    });
    return res.end(text);
  }

  return false;
}

module.exports = { handle };
