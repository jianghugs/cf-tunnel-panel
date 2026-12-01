'use strict';
/**
 * 首次配置向导的判定逻辑（纯读，不写 state）。
 *
 * 什么时候算「还没连上 Cloudflare」：没有 API Token、或没有隧道出口、或没有代理规则。
 * 只判本地配置，不去打 Cloudflare 接口 —— 断网 / 边缘抽风时不能把人锁在门外面。
 *
 * 开关写在 state.settings.onboarded：
 *   { done:true }            走完向导
 *   { done:false, skipped:true }  admin 点了「先跳过」（可再进向导）
 * 没写就是还没走过。
 */
// 必须用 stateProxy：state.js 里的 state 是 let，重新加载后旧引用会指向过期对象
const { stateProxy: state } = require('./state');
const { publicUrlOf } = require('./registry');

// 未完成向导时锁这些页面（方案 B：总览 / 观测 / 监控 照旧能看）
// 隧道出口页已并入概览（v0.29.84），不再单列
const CONFIG_PAGES = ['/rules', '/tools', '/settings'];

function cfCfg() {
  const cf = (state.settings && state.settings.cf) || {};
  return { hasToken: !!cf.token, accountId: cf.accountId || '', zoneId: cf.zoneId || '' };
}

function steps() {
  const cf = cfCfg();
  const tunnels = state.tunnels || [];
  const routes = state.routes || [];
  // 公网地址要以实际配置为准：命名隧道看 publicHostname，快速隧道看运行时 url
  const pubs = tunnels.map((t) => (t && publicUrlOf(t)) || t.publicUrl || '').filter(Boolean);
  return [
    {
      key: 'cf',
      label: '填 Cloudflare 凭证',
      done: cf.hasToken,
      detail: cf.hasToken ? `已保存 API Token${cf.accountId ? ' · 账户 ' + cf.accountId.slice(0, 8) + '…' : ''}` : '还没有 API Token，建隧道和写 DNS 都要它',
    },
    {
      key: 'tunnel',
      label: '建一条隧道出口',
      done: tunnels.length > 0,
      detail: tunnels.length ? `已有 ${tunnels.length} 条隧道出口` : '还没有隧道出口，公网进不来',
    },
    {
      key: 'rule',
      label: '建一条代理规则',
      done: routes.length > 0,
      detail: routes.length ? `已有 ${routes.length} 条代理规则` : '还没有规则，Caddy 不知道该把请求转给谁',
    },
    {
      key: 'public',
      label: '公网能访问',
      done: pubs.length > 0,
      detail: pubs.length ? `公网地址：${pubs[0]}` : '还没有能对外访问的地址',
    },
  ];
}

function status() {
  const list = steps();
  const configured = list.slice(0, 3).every((s) => s.done);
  const ob = (state.settings && state.settings.onboarded) || {};
  const obDone = !!ob.done;
  const skipped = !obDone && !!ob.skipped;
  // 自愈：四步里前三步都齐了（Token + 隧道 + 规则），却从没记过「走完向导」——
  // 这种基本是向导上线之前就配好的老机器，直接视为已完成，别一直提示「没配完」。
  // 只读推导，不写 state：status() 保持纯读，下次 /api/onboard/complete 才落盘。
  const autoDone = configured && !obDone && !skipped;
  const done = obDone || autoDone;
  return {
    configured,
    done,
    autoDone,
    skipped,
    needed: !configured && !done && !skipped,
    cf: cfCfg(),
    tunnels: (state.tunnels || []).length,
    routes: (state.routes || []).length,
    steps: list,
    onAt: ob.at || 0,
    onBy: ob.by || '',
    configPages: CONFIG_PAGES.slice(),
    panelPort: Number(process.env.PORT || 8090),
    panelHost: String((state.settings && state.settings.panelTitle) || ''),
    zoneHint: String((state.settings && state.settings.cf && state.settings.cf.zoneId) || ''),
  };
}

/** 这个页面是不是「配置页」——未完成向导时只锁这些 */
function isConfigPage(p) {
  const key = String(p || '').replace(/\/+$/, '') || '/';
  return CONFIG_PAGES.indexOf(key) !== -1;
}

module.exports = { CONFIG_PAGES, cfCfg, isConfigPage, status, steps };
