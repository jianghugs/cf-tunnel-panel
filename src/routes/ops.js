'use strict';
/**
 * ops 相关路由（C8 拆分自 src/server.js，块内逻辑逐行未改）。
 * 公共依赖统一在 ./_deps.js（十份样板合并后的唯一一份）。
 */
const {
  path,
  auditRecord,
  auditList,
  SEC_HEADERS,
  readBody,
  sendJson,
  saveState,
  state,
  pushCaddy,
  readAccess,
  securityAttempts,
  simulateMatch,
  benchLocalOnce,
  http,
  net,
} = require('./_deps');

async function handle(p, req, res, url) {
  if (p === '/api/bench/local' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const n = Math.min(20, Math.max(1, Number(body && body.n) || 5));
      const port = Number(process.env.CADDY_PORT || '8080');
      const out = [];
      for (let i = 0; i < n; i += 1) out.push(await benchLocalOnce(port));
      const good = out.filter((x) => x.ok).map((x) => x.ttfbMs).sort((a, b) => a - b);
      return sendJson(res, 200, {
        ok: good.length > 0,
        port,
        samples: out,
        ttfbMs: good.length ? { min: good[0], median: good[Math.floor(good.length / 2)], max: good[good.length - 1] } : null,
      });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (p === '/api/audit.csv' && req.method === 'GET') {
    const url = new URL(req.url, 'http://x');
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 2000, 1), 5000);
    const items = auditList({ limit, q: url.searchParams.get('q') || '', date: url.searchParams.get('date') || '' }).rows || [];
    // CSV 单元格：①引号双写；②防 Excel 公式注入 —— 以 = + - @ 开头的单元格
    // 会被 Excel 当公式执行（规则名/对象名都是用户可填的），前面垫一个单引号。
    const cell = (v) => {
      let t = String(v == null ? '' : v);
      if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
      return `"${t.replace(/"/g, '""')}"`;
    };
    const esc = cell;
    const head = ['时间', '谁', 'IP', '方法', '路径', '状态', '耗时ms', '动作', '对象', '结果'];
    const lines = [head.map(esc).join(',')];
    for (const a of items) {
      lines.push([a.at ? new Date(a.at).toLocaleString('sv-SE') : '', a.actor, a.ip, a.method, a.path,
        a.status, a.ms, a.action, a.target, a.ok ? '成功' : '失败'].map(esc).join(','));
    }
    const body = '\uFEFF' + lines.join('\r\n') + '\r\n';   // BOM 让 Excel 认 UTF-8
    res.writeHead(200, {
      ...SEC_HEADERS,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="audit-${new Date().toISOString().slice(0, 10)}.csv"`,
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(body);
    return true;
  }

  // 一键封禁：把「可疑访问」里看到的 IP 直接写进 security.ipDeny
  // （在此之前，两个信息都在，但要人去设置页手抄一遍）
  if ((p === '/api/security/deny' || p === '/api/security/allow') && req.method === 'POST') {
    const denyMode = p.endsWith('/deny');
    try {
      const body = await readBody(req);
      const raw = String(body.ip || '').trim();
      if (!raw || raw.length > 64 || !/^[0-9a-fA-F:.\/]+$/.test(raw)) {
        return sendJson(res, 400, { ok: false, error: 'IP 格式不对（要写成 1.2.3.4 或 2001:db8::1）' });
      }
      let entry = raw;
      if (!raw.includes('/')) {
        const v = net.isIP(raw);
        if (!v) return sendJson(res, 400, { ok: false, error: `不是一个合法 IP：${raw}` });
        entry = v === 6 ? `${raw}/128` : `${raw}/32`;
      } else {
        const [addr, mask] = raw.split('/');
        const v = net.isIP(addr);
        const m = Number(mask);
        if (!v || !Number.isInteger(m) || m < 0 || m > (v === 6 ? 128 : 32)) {
          return sendJson(res, 400, { ok: false, error: 'CIDR 不合法，例如 203.0.113.0/24' });
        }
      }
      const cur = String((state.settings.security && state.settings.security.ipDeny) || '');
      let list = cur.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
      if (denyMode) {
        if (list.includes(entry)) return sendJson(res, 200, { ok: true, added: false, entry, ipDeny: list.join(', ') });
        if (list.length >= 200) return sendJson(res, 400, { ok: false, error: '黑名单最多 200 条，先清掉一些' });
        list.push(entry);
      } else {
        const bans = state.settings.security && state.settings.security.autoBans;
        const hadAuto = !!(bans && typeof bans === 'object' && bans[entry.split('/')[0]]);
        if (hadAuto) delete bans[entry.split('/')[0]];
        if (!list.includes(entry)) {
          if (hadAuto) saveState('auto-ban-manual-clear');
          return sendJson(res, 200, { ok: true, removed: false, entry, ipDeny: list.join(', ') });
        }
        list = list.filter((x) => x !== entry);
      }
      state.settings.security.ipDeny = list.join(', ');
      saveState(denyMode ? 'ip-deny' : 'ip-allow');
      pushCaddy();
      auditRecord({ action: denyMode ? '封禁来源 IP' : '解封来源 IP', target: entry, ok: true });
      const warning = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$)/.test(entry.split('/')[0])
        ? '这是内网/本机地址：如果你正从内网访问面板，封掉会把自己挡在外面'
        : '';
      return sendJson(res, 200, {
        ok: true, added: denyMode, removed: !denyMode, entry, warning,
        ipDeny: state.settings.security.ipDeny, count: list.length,
      });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // IP 封禁看板：列出当前生效的所有黑名单条目（手动 + 自动），附 24h 请求量和自动解封时间
  if (p === '/api/security/bans' && req.method === 'GET') {
    try {
      const sec = state.settings.security || {};
      const list = String(sec.ipDeny || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
      const bans = (sec.autoBans && typeof sec.autoBans === 'object') ? sec.autoBans : {};
      const now = Date.now();
      const items = list.map((entry) => {
        const ip = entry.split('/')[0];
        const ab = bans[ip] || null;
        const activeAb = ab && Number(ab.until) > now ? ab : null;
        return {
          entry,
          ip,
          kind: activeAb ? 'auto' : 'manual',
          at: activeAb ? Number(ab.at) || 0 : 0,
          until: activeAb ? Number(activeAb.until) || 0 : 0,
          triggerCount: activeAb ? Number(activeAb.count) || 0 : 0,
          total24h: 0,
          lastTs: 0,
        };
      });
      // 近 24h 访问统计：只读 access.log 末尾最多 2MB，先用行包含 ip 预过滤（毫秒级）
      try {
        const fs = require('fs');
        const logFile = require('../core/paths').ACCESS_LOG_FILE;
        const st = fs.statSync(logFile);
        const maxBytes = 2 * 1024 * 1024;
        const start = Math.max(0, st.size - maxBytes);
        const len = st.size - start;
        if (len > 0 && items.length) {
          const fd = fs.openSync(logFile, 'r');
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, start);
          fs.closeSync(fd);
          const lines = buf.toString('utf8').split('\n');
          const minTs = now - 24 * 3600 * 1000;
          for (const line of lines) {
            if (!line || line.length < 20) continue;
            for (const it of items) {
              if (!line.includes(it.ip)) continue;
              try {
                const o = JSON.parse(line);
                if (!String(o.logger || '').includes('http.log.access')) continue;
                const ts = (typeof o.ts === 'number' ? o.ts * 1000 : Date.parse(String(o.ts || ''))) || 0;
                if (ts < minTs) continue;
                const rq = o.request || {};
                const cip = String(o.client_ip || rq.client_ip || rq.remote_ip || '').trim();
                if (cip !== it.ip) continue;
                it.total24h += 1;
                if (ts > it.lastTs) it.lastTs = ts;
              } catch { /* 半行忽略 */ }
              break;
            }
          }
        }
      } catch { /* 日志暂不可读不影响封禁列表 */ }
      const ab = sec.autoBan || {};
      return sendJson(res, 200, {
        ok: true,
        items,
        manual: items.filter((x) => x.kind === 'manual').length,
        auto: items.filter((x) => x.kind === 'auto').length,
        autoBan: {
          enabled: ab.enabled !== false,
          threshold: Number(ab.threshold) || 20,
          windowMin: Number(ab.windowMin) || 10,
          banHours: Number(ab.banHours) || 24,
        },
      });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message || String(e) });
    }
  }

  // 一键解除全部封禁（手动黑名单 + 自动封禁记录一起清空）
  if (p === '/api/security/clear-bans' && req.method === 'POST') {
    try {
      const sec = state.settings.security || {};
      const n = String(sec.ipDeny || '').split(/[,\s]+/).filter(Boolean).length;
      state.settings.security.ipDeny = '';
      state.settings.security.autoBans = {};
      saveState('ip-deny-clear');
      await pushCaddy();
      auditRecord({ action: '清空全部 IP 黑名单', target: `解除 ${n} 条`, ok: true });
      return sendJson(res, 200, { ok: true, cleared: n });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message || String(e) });
    }
  }

  if (p === '/api/security/attempts' && req.method === 'GET') {
    const hours = Math.min(Math.max(Number(url.searchParams.get('hours')) || 24, 0.1), 168);
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 3000, 100), 5000);
    return sendJson(res, 200, securityAttempts(hours, limit));
  }

  if (p === '/api/access' && req.method === 'GET') {
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 100)));
    const d = readAccess(limit);
    // minimal=1：只要 summary（总数 / 2xx·4xx·5xx / Top 路径与域名），不要明细行。
    // 概览页那张「请求总数」卡就是这种用法 —— 它原来拉 200 行，而每行还要跑一次
    // simulateMatch 去标「命中了哪条规则」，纯属白烧 CPU 和带宽。
    // 注意 summary 本来就是按 limit 条算的，所以传同样的 limit 数字不会变。
    if (url.searchParams.get('minimal') === '1') {
      return sendJson(res, 200, Object.assign({}, d, { rows: [] }));
    }
    // 给每行标上它命中的规则，前端才能「点日志跳到规则」
    const rows = ((d && d.rows) || []).map((r) => {
      const m = simulateMatch(String(r.uri || '/').split('?')[0], r.host || '', r.method || 'GET');
      const idx = m && m.matched ? (m.ofIndex != null ? m.ofIndex : m.index - 1) : -1;
      const rule = idx >= 0 ? state.routes[idx] : null;
      return rule ? Object.assign({}, r, { rule: { id: rule.id, name: rule.name } }) : r;
    });
    return sendJson(res, 200, Object.assign({}, d, { rows }));
  }

  // 访问日志导出 CSV（和审计 CSV 同一套写法：BOM + CRLF + 公式注入防护）
  if (p === '/api/access.csv' && req.method === 'GET') {
    const limit = Math.max(1, Math.min(2000, Number(url.searchParams.get('limit') || 200)));
    const rows = readAccess(limit).rows || [];
    const cell = (v) => {
      let t = String(v === undefined || v === null ? '' : v);
      if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
      return /["\n\r,]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const head = ['时间', '主机', '方法', '路径', '状态', '耗时ms', '字节', '来源IP'];
    const lines = [head.join(',')];
    for (const r of rows) {
      lines.push([
        new Date(r.at || Date.now()).toISOString(),
        r.host || '', r.method || '', r.uri || '', r.status || '', r.durMs || 0, r.size || 0, r.ip || '',
      ].map(cell).join(','));
    }
    const body = Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8');
    res.writeHead(200, {
      ...SEC_HEADERS,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="access-${new Date().toISOString().slice(0, 10)}.csv"`,
      'Cache-Control': 'no-store',
      'Content-Length': body.length,
    });
    return res.end(body);
  }

  return false;
}

module.exports = { handle };
