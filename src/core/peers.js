'use strict';

// 多机器 federation：把其他机器上的面板 /healthz 收进来做只读观测。
// 只读，不共享 session/state，不做跨机控制；配置在 settings.peers，走面板 API。
const { getV4 } = require('./httpv4');

let _memo = { at: 0, data: null };

async function probePeers(peers) {
  const list = (peers || []).filter((x) => x && x.enabled !== false && x.url);
  if (!list.length) return [];
  const now = Date.now();
  if (_memo.data && now - _memo.at < 30000) return _memo.data;
  const out = await Promise.all(list.map(async (p) => {
    const u = String(p.url).replace(/\/+$/, '') + '/healthz';
    try {
      const r = await getV4(u, { timeout: 8000, headers: { 'User-Agent': 'cf-tunnel-panel-peer' } });
      let j = null;
      try { j = JSON.parse(r.body); } catch { /* 不是 JSON 也算在线，只是没摘要 */ }
      return { id: p.id, name: p.name || p.id, url: p.url, ok: true, lastSeen: Date.now(), health: j, error: null };
    } catch (e) {
      return { id: p.id, name: p.name || p.id, url: p.url, ok: false, lastSeen: Date.now(), health: null, error: String((e && e.message) || e) };
    }
  }));
  _memo = { at: now, data: out };
  return out;
}

function clearPeerMemo() {
  _memo = { at: 0, data: null };
}

module.exports = { probePeers, clearPeerMemo };
