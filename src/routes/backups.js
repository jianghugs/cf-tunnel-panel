'use strict';
/**
 * backups 相关路由（C8 拆分自 src/server.js，块内逻辑逐行未改）。
 * 公共依赖统一在 ./_deps.js（十份样板合并后的唯一一份）。
 */
const {
  fs,
  path,
  BACKUP_DIR,
  SEC_HEADERS,
  log,
  readBody,
  sendJson,
  setState,
  deepDefault,
  defaultState,
  migrateState,
  normalizeTunnels,
  saveState,
  validateRoutes,
  state,
  clearBasicCache,
  session,
  secret,
  pushCaddy,
  syncTunnels,
  diffRoutes,
  dockerContainers,
  _notify,
  notify,
  users,
  authOf,
  auditRecord,
  clientIpOf,
} = require('./_deps');

const remotebackup = require('../core/remotebackup');

async function handle(p, req, res, url) {
  if (p === '/api/backups/diff' && req.method === 'GET') {
    try {
      const name = String(url.searchParams.get('a') || '').trim();
      if (!/^[\w.\-]+\.json$/.test(path.basename(name))) throw new Error('备份文件名不合法');
      const file = path.join(BACKUP_DIR, path.basename(name));
      if (!fs.existsSync(file)) throw new Error('找不到这份备份');
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      migrateState(parsed);
      const oldState = deepDefault(parsed, defaultState());
      const d = diffRoutes(oldState.routes, state.routes);
      return sendJson(res, 200, { ok: true, against: path.basename(name), currentRoutes: state.routes.length, backupRoutes: oldState.routes.length, ...d });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (p === '/api/backups' && req.method === 'GET') {
    try {
      // 分层保留后总量可达几十份（近 20 + 24 小时内每小时 1 + 30 天内每天 1），
      // 砍到 20 条会让老的那批永远看不到，回滚点等于白留。
      const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 200);
      return sendJson(res, 200, { ok: true, files });
    } catch {
      return sendJson(res, 200, { ok: true, files: [] });
    }
  }

  // 备份单份下载（要把某份配置拿走看/存档时用）
  if (p === '/api/backups/download' && req.method === 'GET') {
    // 备份文件是全量 state：CF API Token、两条隧道的 Token、所有人密码 hash 全在里面。
    // 这套面板的 GET 一律放行（只读账号也能读状态），所以这道门必须显式加 ——
    // 只读账号只保留「看备份列表」，下载一律挡掉。
    if ((authOf(req).role || 'admin') !== 'admin') {
      return sendJson(res, 403, {
        ok: false, code: 'readonly',
        error: '备份里含全部密钥（CF Token / 隧道 Token / 密码 hash），只有管理员能下载',
      });
    }
    const name = String(url.searchParams.get('file') || '');
    if (!/^[\w.\-]+\.json$/.test(name)) return sendJson(res, 400, { ok: false, error: '文件名不合法' });
    const full = path.join(BACKUP_DIR, name);
    try {
      const body = fs.readFileSync(full);
      res.writeHead(200, {
        ...SEC_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'no-store',
        'Content-Length': body.length,
      });
      return res.end(body);
    } catch {
      return sendJson(res, 404, { ok: false, error: '没有这份备份（可能已被清理）' });
    }
  }

  // 一键回滚到某份滚动备份
  if (p === '/api/backups/restore' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const name = path.basename(String(body.file || ''));
      if (!/^[\w.\-]+\.json$/.test(name)) throw new Error('备份文件名不合法');
      const file = path.join(BACKUP_DIR, name);
      if (!fs.existsSync(file)) throw new Error('备份不存在：' + name);
      const prevTunnels = JSON.parse(JSON.stringify(state.tunnels));
      const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
      migrateState(obj);
      const next = deepDefault(obj, defaultState());
      next.routes = validateRoutes(next.routes || [], state.routes);
      next.version = 3;
      setState(next);
      normalizeTunnels();
      saveState('restore');
      await pushCaddy();
      const restarted = syncTunnels(prevTunnels);
      log(`已回滚到备份 ${name}（${state.routes.length} 条规则${restarted.length ? '，重启出口：' + restarted.join('、') : ''}）`, 'panel');
      return sendJson(res, 200, { ok: true, file: name, routeCount: state.routes.length, restarted });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // ---- Docker 容器（一键加规则）
  // ---- 异地备份（SSH）：配置 / 私钥 / 测试连通 / 立即备份 ----
  if (p === '/api/backup/remote' && req.method === 'GET') {
    const rb = remotebackup.validate(state.settings.remoteBackup || {});
    return sendJson(res, 200, {
      ok: true,
      cfg: {
        enabled: rb.enabled, host: rb.host, port: rb.port, user: rb.user, dir: rb.dir,
        keep: rb.keep, hours: rb.hours, hasKey: remotebackup.hasKey(),
        keyHint: rb.keyHint || remotebackup.fingerprint() || '',
      },
      last: { at: rb.lastRunAt || 0, ok: rb.lastOk, msg: rb.lastMsg || '', size: rb.lastSize || 0 },
    });
  }
  if (p === '/api/backup/remote' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const rb = remotebackup.validate(body || {});
      const prev = state.settings.remoteBackup || {};
      state.settings.remoteBackup = {
        enabled: rb.enabled, host: rb.host, port: rb.port, user: rb.user, dir: rb.dir,
        keep: rb.keep, hours: rb.hours,
        lastRunAt: prev.lastRunAt || 0,
        lastOk: prev.lastOk === undefined ? null : prev.lastOk,
        lastMsg: prev.lastMsg || '', lastSize: prev.lastSize || 0,
        keyHint: prev.keyHint || remotebackup.fingerprint() || '',
      };
      await saveState('remote-backup');
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: req.method, path: p, status: 200,
        action: '修改异地备份配置', target: 'host=' + (rb.host || '空') + ' dir=' + rb.dir });
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (p === '/api/backup/remote/key' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const r = remotebackup.saveKey(body && body.key);
      state.settings.remoteBackup = Object.assign({}, state.settings.remoteBackup || {}, { keyHint: r.keyHint });
      await saveState('remote-backup-key');
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: req.method, path: p, status: 200,
        action: '保存异地备份私钥', target: r.keyHint });
      return sendJson(res, 200, { ok: true, keyHint: r.keyHint });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (p === '/api/backup/remote/test' && req.method === 'POST') {
    try {
      const r = await remotebackup.test(state.settings.remoteBackup || {});
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: req.method, path: p, status: r.ok ? 200 : 400,
        action: '测试异地备份连通', target: r.ok ? 'ok' : String(r.error || 'fail').slice(0, 120) });
      return sendJson(res, r.ok ? 200 : 400, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (p === '/api/backup/remote/run' && req.method === 'POST') {
    const cfg = state.settings.remoteBackup || {};
    try {
      const r = await remotebackup.backup(cfg);
      const mb = (r.size / 1048576).toFixed(2);
      state.settings.remoteBackup = Object.assign({}, cfg, {
        // lastOkAt 必须和 server.js 的定时任务保持一致：只写 lastRunAt 的话，
        // 「手动备份成功」不会刷新「最后一次成功」，RemoteBackupFailing 会误报。
        lastRunAt: Date.now(), lastOkAt: Date.now(), lastOk: true, lastSize: r.size,
        lastMsg: `已推送 ${r.name}（${mb} MB）` + (r.pruned ? `，远端清了 ${r.pruned} 份旧备份` : '')
          + (r.shrinkPct ? `｜体积比上次少了 ${r.shrinkPct}%` : ''),
      });
      await saveState('remote-backup-run');
      auditRecord({ actor: authOf(req).who, ip: clientIpOf(req), method: req.method, path: p, status: 200,
        action: '异地备份', target: r.name });
      log(`异地备份成功：${r.name}（${mb} MB）→ ${r.remote}`, 'panel');
      return sendJson(res, 200, { ok: true, name: r.name, size: r.size, remote: r.remote, pruned: r.pruned });
    } catch (e) {
      state.settings.remoteBackup = Object.assign({}, cfg, {
        lastRunAt: Date.now(), lastOk: false, lastMsg: e.message,
        lastOkAt: Number(cfg.lastOkAt) || 0,
      });
      try { await saveState('remote-backup-run'); } catch { /* ignore */ }
      log('异地备份失败：' + e.message, 'panel');
      // 手动点的备份失败也必须推通知：定时任务那条路早就有了，手动这条路原来只写一行日志。
      // 而需要点「立即备份」的时候，往往正是要做危险操作之前 —— 失败没感知最致命。
      try {
        notify('remoteBackup', '异地备份失败（手动触发）',
          `${e.message}\n\n目标：${cfg.user || 'root'}@${cfg.host || '?'}:${cfg.port || 22}${cfg.dir || ''}\n触发人：${authOf(req).who || '?'}`).catch(() => {});
      } catch { /* 通知失败不影响返回 */ }
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (p === '/api/docker/containers' && req.method === 'GET') {
    return sendJson(res, 200, await dockerContainers());
  }

  // ---- 只读账号：v0.29.73 起落到用户表的 viewer 槽位（老接口保留，语义仍是「只留一个」）
  if (p === '/api/viewer' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const r = users.upsertSlot('viewer', body);
      saveState('users');
      clearBasicCache();
      // 只踢这张卡自己的账号：管理员在设置页改只读账号，不该把自己踢下线
      const kickedViewer = r.revokedUser ? session.revokeUser(r.revokedUser, authOf(req).sid) : 0;
      log(r.user ? `已设置只读账号 ${r.user}` + (kickedViewer ? `（该账号 ${kickedViewer} 个会话已失效）` : '') : '已关闭只读账号', 'panel');
      return sendJson(res, 200, { ok: true, viewer: { user: r.user, hasPass: r.hasPass }, relogin: kickedViewer > 0, revoked: kickedViewer });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (p === '/api/notify/test' && req.method === 'POST') {
    let channelId = '';
    try { const b = await readBody(req); channelId = String(b.channelId || ''); } catch { /* 无 body 就发全部 */ }
    const channels = _notify.channelList();
    const okSent = await notify('test', '面板通知测试', `${state.tunnels.length} 个出口，${state.routes.length} 条规则`,
      { force: true, ignoreDisabled: true, channelId });
    return sendJson(res, 200, {
      ok: okSent,
      configured: channels.length > 0,
      channels: channels.map((c) => ({ id: c.id, name: c.name, format: c.format })),
      channelId: channelId || 'all',
    });
  }

  // ---- 一次性分享链接
  return false;
}

module.exports = { handle };
