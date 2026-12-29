'use strict';
/**
 * 后台巡检（出口状态采样、分享链接清理）
 * 从 src/server.js 按职责拆出（v0.9.0），仅做搬运，行为不变。
 */

 const os=require('os');
const net = require('net');

const { log } = require('./util');
const _state = require('./state');
const state = _state.stateProxy;
const { saveState } = require('./state');
const { publicUrlOf, tunnelRt } = require('./registry');
const { caddy } = require('./caddy');
const { pushCaddy } = require('./pusher');
const { readAccess, sampleHistory, securityAttempts } = require('./insight');
const history = require('./history');
const audit = require('./audit');
const insight = require('./insight');
const { notify } = require('./notify');
const lease = require('./lease');

/**
 * 只有 leader 才发通知。
 * 横向扩展下两个实例都跑这份巡检、读的是同一份 access.log，
 * 不门控就会出现「一条故障，两份告警」——用户会以为出了两次事。
 * 采样（历史曲线）仍各实例本地做，那是给各自页面看的。
 */
function alertOnlyLeader(event, title, text, opts) {
  let leader = true;
  try { leader = lease.isLeader(); } catch { leader = true; }
  if (!leader) return;
  return notify(event, title, text, opts);
}

/** 容错的 isLeader（lease 未初始化时按 true 处理，便于本地/测试跑单实例） */
function safeLeader() {
  try { return lease.isLeader(); } catch { return true; }
}
let seenCaddyOk = true;
let histTick = 0;
let lastSpike = 0;      // 上次 5xx 告警时间（防刷屏）
let lastLoginAlert = 0;
let lastScanAlert = 0;
const prevTunnelStatus = new Map();   // 出口 id -> 上一次看到的状态（用来发现「恢复了」） // 采样节拍：每 12 次（12×5s=60s）落一个点
const AUTO_BAN_PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fe80:|f[cd][0-9a-f]{2}:)/i;

/** 自动封禁：把窗口内 401/403 超阈值的 IP 写进 security.ipDeny，记到期时间（v0.29.162）。
 *  只由 leader 调用 —— 两边都写会把 state 和 Caddy 推来推去。 */
function applyAutoBans(hits, cfg) {
  try {
    const sec = state.settings.security || (state.settings.security = {});
    const bans = sec.autoBans && typeof sec.autoBans === 'object' ? sec.autoBans : (sec.autoBans = {});
    const list = String(sec.ipDeny || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
    let n = 0;
    for (const it of hits || []) {
      const ip = String((it && it.ip) || '').trim();
      if (!ip || AUTO_BAN_PRIVATE.test(ip)) continue;
      const v = net.isIP(ip);
      if (!v) continue;
      const entry = ip + (v === 6 ? '/128' : '/32');
      if (list.includes(entry)) continue;
      if (bans[ip] && Number(bans[ip].until) > Date.now()) continue;
      list.push(entry);
      bans[ip] = { entry, at: Date.now(), until: Date.now() + cfg.banHours * 3600 * 1000, count: Number(it.count) || 0 };
      n += 1;
      try { audit.record({ action: '自动封禁来源 IP', target: entry, ok: true }); } catch { /* 审计失败不影响封禁 */ }
    }
    if (!n) return 0;
    sec.ipDeny = list.join(', ');
    saveState('auto-ban');
    pushCaddy().catch(() => {});
    return n;
  } catch (e) { log('自动封禁失败：' + (e && e.message), 'panel'); return 0; }
}

/** 到期自动解封（leader 每次 tick 检查） */
function expireAutoBans() {
  try {
    const sec = state.settings.security || {};
    const bans = sec.autoBans;
    if (!bans || typeof bans !== 'object') return;
    const now = Date.now();
    const dead = Object.keys(bans).filter((ip) => !bans[ip] || !(Number(bans[ip].until) > now));
    if (!dead.length) return;
    const list = String(sec.ipDeny || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
    let changed = false;
    for (const ip of dead) {
      const entry = bans[ip] && bans[ip].entry;
      if (entry) { const i = list.indexOf(entry); if (i >= 0) { list.splice(i, 1); changed = true; } }
      delete bans[ip];
    }
    if (changed) {
      sec.ipDeny = list.join(', ');
      saveState('auto-unban');
      pushCaddy().catch(() => {});
      try { audit.record({ action: '自动解封来源 IP', target: dead.join(', '), ok: true }); } catch { /* ignore */ }
    } else {
      saveState('auto-unban');
    }
  } catch (e) { /* ignore */ }
}

function startMonitor() {
  setInterval(async () => {
    histTick += 1;
    try { if (safeLeader()) expireAutoBans(); } catch { /* 到期解封失败不影响巡检 */ }
    // 出口恢复：上一次是 stopped/error/starting，这一次 running → 告诉用户一声
    try {
      for (const t of state.tunnels || []) {
        const rt = tunnelRt(t.id) || {};
        const now = rt.status || 'stopped';
        const before = prevTunnelStatus.get(t.id);
        if (before && before !== 'running' && now === 'running' && t.enabled) {
          alertOnlyLeader('tunnelUp', `出口「${t.name}」已恢复`,
            `${t.name} 重新上线（此前状态：${before}）\n地址：${publicUrlOf(t) || '(等待分配)'}\n主机：${os.hostname()}`);
        }
        prevTunnelStatus.set(t.id, now);
      }
    } catch { /* 巡检不能因为一个出口报错就停摆 */ }
    // 每 5 分钟体检一次：5xx 尖峰 + 登录失败集中，命中就发通知（notify 自带冷却/静默）
    if (histTick % 60 === 0) {
      try {
        const now = Date.now();
        // 带上 since：只读最近 5 分钟需要的字节（约 256KB），不再每次都啃 512KB
        const acc = await insight.readAccessAsync(600, { since: now - 5 * 60 * 1000 });
        const rows = (acc && acc.rows) || [];
        const recent = rows.filter((r) => now - (r.at || 0) < 5 * 60 * 1000);
        const bad = recent.filter((r) => Number(r.status) >= 500);
        if (recent.length >= 20 && bad.length / recent.length >= 0.1 && now - lastSpike > 15 * 60 * 1000) {
          lastSpike = now;
          alertOnlyLeader('errorSpike', '面板：5 分钟内 5xx 比例偏高',
            `${bad.length}/${recent.length} 个请求是 5xx（${Math.round((bad.length / recent.length) * 100)}%）\n主机：${os.hostname()}`);
        }
        // 公网有人扫 /db /term 这类服务：单 IP 窗口内 401/403/429 超阈值 → 自动封禁（v0.29.162，可关）或只告警
        const abCfg = (state.settings.security && state.settings.security.autoBan) || {};
        const abThr = Math.max(1, Number(abCfg.threshold) || 20);
        const abWin = Math.max(1, Number(abCfg.windowMin) || 10);
        const abHours = Math.max(1, Number(abCfg.banHours) || 24);
        const abExcl = String(abCfg.excludePaths == null ? '/v1' : abCfg.excludePaths)
          .split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
        // 429 只统计登录口路径（/api/login、/panel/login 等），避免网页批量加载触发全局 30/s 限流被误封
        const lg429 = String(((state.settings.security || {}).loginLimit || {}).paths || '/panel/login,/api/login')
          .split(',').map((x) => x.trim()).filter(Boolean);
        const sec = securityAttempts(abWin / 60, 2000, { excludePaths: abExcl, include429: lg429 });
        const worst = (sec.byIp || [])[0];
        let bannedNow = 0;
        if (abCfg.enabled !== false && safeLeader() && worst && worst.count >= abThr) {
          bannedNow = applyAutoBans((sec.byIp || []).filter((x) => x && x.count >= abThr),
            { banHours: abHours, windowMin: abWin, threshold: abThr });
        }
        if (now - lastScanAlert > 30 * 60 * 1000) {
          if (bannedNow) {
            lastScanAlert = now;
            alertOnlyLeader('authScan', `面板：已自动封禁 ${bannedNow} 个 IP`,
              `窗口 ${abWin} 分钟、阈值 ${abThr} 次 401/403/429（排除：${abExcl.join('、') || '无'}）\n封 ${abHours} 小时后自动解封；在「观测 → 可疑访问」里可看可解封。`);
          } else if (worst && worst.count >= abThr) {
            lastScanAlert = now;
            alertOnlyLeader('authScan', '面板：有 IP 在反复试探受保护服务',
              `${worst.ip} 在 ${abWin} 分钟内被拒 ${worst.count} 次\n打的规则：${(worst.rules || []).join('、') || '未命中规则'}\n可以在「代理规则」里给该路径加 IP 白名单或基础认证。`);
          }
        }
        const fails = ((await audit.listAsync({ limit: 200 })).rows || []).filter((a) => a.action === '登录失败' && now - (a.at || 0) < 10 * 60 * 1000);
        if (fails.length >= 5 && now - lastLoginAlert > 15 * 60 * 1000) {
          lastLoginAlert = now;
          const ips = [...new Set(fails.map((f) => f.ip))].slice(0, 3).join('、');
          alertOnlyLeader('loginFail', '面板：10 分钟内多次登录失败',
            `${fails.length} 次失败，来源：${ips}\n如果不是你自己，建议改口令并开只读账号。`);
        }
      } catch {}
    }
    // 采样只由 leader 写：曲线是「集群视角」，两台都写会互相覆盖/重复；
    // 写进同一个文件后两边读到的就是同一份历史（v0.19.0）。
    // 触发条件看「文件里最后一条采样有多旧」而不是 tick 计数：
    // 以前按 histTick % 12 采样，进程一重启相位就归零，主备切换时会漏掉整整一分钟（v0.19.1 修）。
    if (safeLeader()) {
      try {
        const last = history.sampleList().slice(-1)[0];
        if (!last || Date.now() - last.t >= 55000) sampleHistory();
      } catch { if (histTick % 12 === 0) sampleHistory(); }
    }
    for (const t of state.tunnels) {
      const rt = tunnelRt(t.id);
      const cur = { status: rt.status, url: rt.url };
      const prev = seenRt.get(t.id);
      if (prev) {
        if (cur.status !== prev.status && (cur.status === 'error' || (prev.status === 'running' && cur.status === 'stopped'))) {
          alertOnlyLeader('tunnelDown', `出口「${t.name}」${cur.status === 'error' ? '异常' : '已停止'}`,
            `${rt.lastError || '进程不在了'}\n模式：${t.mode}\n主机：${os.hostname()}`);
        }
        if (cur.url && prev.url && cur.url !== prev.url) {
          alertOnlyLeader('urlChange', `出口「${t.name}」换了公网域名`, `旧：${prev.url}\n新：${cur.url}`);
        }
      }
      seenRt.set(t.id, cur);
    }
    // 真失败一定带 caddy.error（pusher.js 里写的是 e.message 并会打一行日志）；error 仍是 null
    // 只可能是「刚被提升为 leader、第一次 pushCaddy 还没回来」的初始态（caddy.js 里 ok:false,
    // error:null）。以前这个窗口每次蓝绿切换都会误报一条「未知错误」。
    if (seenCaddyOk && !caddy.ok && caddy.error) alertOnlyLeader('caddyFail', 'Caddy 配置下发失败', String(caddy.error));
    seenCaddyOk = caddy.ok;
  }, 5000).unref();
}

// ---------------------------------------------------------------- 一次性分享链接
function shareUrl(token) {
  const base = state.tunnels.map(publicUrlOf).filter(Boolean)[0];
  return base ? `${base.replace(/\/+$/, '')}/s/${token}` : `/s/${token}`;
}

function shareJanitor() {
  setInterval(() => {
    const now = Date.now();
    const before = (state.shares || []).length;
    state.shares = (state.shares || []).filter((s) => s.expiresAt > now);
    if (state.shares.length !== before) {
      saveState('share-expire');
      log(`已清理 ${before - state.shares.length} 条过期分享链接`, 'panel');
      pushCaddy().catch(() => {});
    }
  }, 15000).unref();
}

// ---------------------------------------------------------------- Docker 容器

const seenRt = new Map(); // tunnelId -> 上次采样的状态

module.exports = { seenCaddyOk, shareJanitor, shareUrl, startMonitor, applyAutoBans, expireAutoBans };
