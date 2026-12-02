'use strict';
/**
 * 下发 state 之前统一脱敏。
 *
 * 为什么必须统一：这套面板的读请求「一律放行」（只读账号也能看全部状态），
 * 所以任何把 state 片段交给前端的接口，都得先过这里。
 * 历史上漏过两次：
 *   1) /api/export 只清了 tunnels[].token 与 panel.pass，settings.cf.token、
 *      users[].pass、notify.channels[].secret 全是明文；
 *   2) /api/backups/download 干脆没脱敏，只读账号能把整套凭据下走。
 *
 * 规矩：以后往 state 里加任何密钥字段，都要在这里对应清掉，否则导出就会漏。
 * 需要完整值的地方（导出含 token 版、备份还原）必须显式走 { full: true } 并且只给管理员。
 */

/** 清一个可能不存在的字段，返回是否真的清了。 */
function blank(obj, key) {
  if (!obj || typeof obj !== 'object') return false;
  if (!(key in obj)) return false;
  obj[key] = '';
  return true;
}

/**
 * 返回脱敏后的 state 深拷贝（原对象不动）。
 * @param {object} state 当前 state
 * @param {{full?: boolean}} [opts] full=true 时原样返回（调用方必须已校验管理员身份）
 */
function redactState(state, opts = {}) {
  const copy = JSON.parse(JSON.stringify(state || {}));
  if (opts.full) return copy;

  const s = copy.settings && typeof copy.settings === 'object' ? copy.settings : (copy.settings = {});

  // 面板登录口令 + 账号口令（都是 bcrypt hash，泄漏后可离线优化）
  blank(copy.panel, 'pass');
  // 旧格式的两个单账号（viewer / operator）还留在 state 里做兼容，同样带 bcrypt hash
  blank(copy.viewer, 'pass');
  blank(copy.operator, 'pass');
  for (const u of copy.users || []) blank(u, 'pass');

  // 隧道 Token（拿到就能接管这条隧道的流量）
  for (const t of copy.tunnels || []) blank(t, 'token');

  // 规则的基础认证口令（Caddy basic auth 存的是 bcrypt，字段名就叫 hash）
  for (const r of copy.routes || []) {
    if (r && r.basicAuth && typeof r.basicAuth === 'object') {
      blank(r.basicAuth, 'hash');
      blank(r.basicAuth, 'pass');
    }
  }

  // Cloudflare API Token（拿到就能改整个 zone：DNS / 隧道 / 缓存）
  if (s.cf && typeof s.cf === 'object') blank(s.cf, 'token');

  // 告警 hook 的令牌（拿到就能往这里灌告警）
  if (s.alerts && typeof s.alerts === 'object') blank(s.alerts, 'hookToken');

  // 通知通道：地址与密钥都算（飞书/钉钉的 webhook 地址本身就带着 token）
  if (s.notify && typeof s.notify === 'object') {
    blank(s.notify, 'url');
    for (const c of s.notify.channels || []) {
      if (!c || typeof c !== 'object') continue;
      blank(c, 'url');
      blank(c, 'secret');
    }
  }

  // 二次验证：密钥、待确认密钥、恢复码
  if (copy.totp && typeof copy.totp === 'object') {
    blank(copy.totp, 'secret');
    blank(copy.totp, 'pending');
    if (Array.isArray(copy.totp.recovery)) copy.totp.recovery = [];
  }

  // API 令牌：只留元信息（名字/时间/权限），hash 抹掉
  for (const tk of copy.tokens || []) blank(tk, 'hash');

  return copy;
}

module.exports = { redactState };
