'use strict';
// 异地备份（SSH）：把 state.json / sessions.json / backups / config 打成 tar.gz 推到另一台机器。
// 设计要点：
//  - 私钥只落 DATA_DIR/remote-backup/id_ed25519（0600），state.json 里只存指纹，界面不回显
//  - 所有外部命令都用 spawn 传 argv 数组，不拼 shell 字符串；host/user/dir 先过白名单校验
//  - 只在 leader 上跑定时（standby 不推）；每次结果写回 state，界面能看到上次成功/失败
//  - 远端只用 ssh / mkdir / dd / ls / rm 这几个基础命令，不要求 rsync
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const { DATA_DIR } = require('./paths');
const { log } = require('./util');

const KEY_DIR = path.join(DATA_DIR, 'remote-backup');
const KEY_FILE = path.join(KEY_DIR, 'id_ed25519');
const TMP_DIR = path.join(DATA_DIR, 'tmp');

const HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,252})$/;
const USER_RE = /^[A-Za-z0-9._-]{1,32}$/;
const DIR_RE = /^\/[A-Za-z0-9._/-]{0,200}$/;
const NAME_RE = /^cfp-[\w.-]+\.tgz$/;

function defaults() {
  return {
    enabled: false,
    host: '',
    port: 22,
    user: 'root',
    dir: '/root/cfp-backup',
    keep: 30,
    hours: 24,
    lastRunAt: 0,
    lastOk: null,
    lastMsg: '',
    lastSize: 0,
    keyHint: '',
  };
}

function hasKey() {
  try {
    return fs.statSync(KEY_FILE).isFile();
  } catch {
    return false;
  }
}

function keyPath() {
  return hasKey() ? KEY_FILE : '';
}

function validate(cfg) {
  const out = Object.assign(defaults(), cfg || {});
  const host = String(out.host || '').trim();
  if (host && !HOST_RE.test(host)) throw new Error('主机名只能用字母数字和 . _ -（1–253 位）');
  const user = String(out.user || '').trim() || 'root';
  if (!USER_RE.test(user)) throw new Error('用户名只能用字母数字和 . _ -（1–32 位）');
  let dir = String(out.dir || '').trim() || '/root/cfp-backup';
  if (!DIR_RE.test(dir)) throw new Error('远端目录必须是绝对路径，且只能含字母数字和 . _ - /');
  if (dir.split('/').includes('..')) throw new Error('远端目录里不能出现 ..');
  dir = dir.replace(/\/+$/, '') || '/';
  const port = Number(out.port) || 22;
  if (!(port >= 1 && port <= 65535)) throw new Error('端口要在 1–65535 之间');
  const keep = Math.min(60, Math.max(1, Number(out.keep) || 30));
  const hours = Math.min(720, Math.max(1, Number(out.hours) || 24));
  return Object.assign(out, { host, user, dir, port, keep, hours, enabled: out.enabled === true });
}

function sshArgs(cfg, remote) {
  const a = ['-p', String(cfg.port),
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=5'];
  const k = keyPath();
  if (k) a.push('-i', k);
  a.push(`${cfg.user}@${cfg.host}`);
  for (const r of remote) a.push(r);
  return a;
}

/** 跑一条远端命令。opts.file = 把本地文件灌进 stdin；opts.input = 灌一段文本。 */
function runSsh(cfg, remote, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let ch;
    try {
      ch = spawn('ssh', sshArgs(cfg, remote), { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return finish({ code: -1, out: '', err: '启动 ssh 失败：' + e.message });
    }
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { ch.kill('SIGKILL'); } catch { /* ignore */ }
      finish({ code: -2, out, err: err + '\n（超时）' });
    }, Math.max(5000, o.timeout || 20000));
    ch.stdout.on('data', (d) => { if (out.length < 40000) out += d.toString(); });
    ch.stderr.on('data', (d) => { if (err.length < 20000) err += d.toString(); });
    ch.on('error', (e) => { clearTimeout(timer); finish({ code: -1, out, err: '启动 ssh 失败：' + e.message }); });
    ch.on('close', (code) => { clearTimeout(timer); finish({ code, out, err }); });
    if (o.file) {
      const rs = fs.createReadStream(o.file);
      rs.on('error', (e) => { try { ch.kill('SIGKILL'); } catch { /* ignore */ } finish({ code: -3, out, err: '读本地文件失败：' + e.message }); });
      rs.pipe(ch.stdin);
    } else if (o.input) {
      ch.stdin.end(o.input);
    } else {
      ch.stdin.end();
    }
  });
}

function sshErr(r) {
  if (r.code === -1 || r.code === -2 || r.code === -3) return String(r.err || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const s = String(r.err || '').replace(/\s+/g, ' ').trim();
  return (s || `退出码 ${r.code}`).slice(0, 300);
}

function requireReady(cfg) {
  if (!cfg.host) throw new Error('先填主机名');
  if (!hasKey()) throw new Error('还没有 SSH 私钥：先把私钥粘贴进来保存一次');
}

/** 存私钥：只接受 PEM 头，写完 chmod 600，并返回指纹（sha256 前 16 位，界面只显示这个）。 */
function saveKey(text) {
  const pem = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(pem)) throw new Error('这不像一份私钥（要以 -----BEGIN ... PRIVATE KEY----- 开头）');
  if (pem.length < 200) throw new Error('私钥太短了，检查是不是只粘了一半');
  if (!/-----END [A-Z ]*PRIVATE KEY-----$/.test(pem)) throw new Error('私钥缺少结尾行（-----END ... PRIVATE KEY-----）');
  fs.mkdirSync(KEY_DIR, { recursive: true });
  fs.writeFileSync(KEY_FILE, pem + '\n', { mode: 0o600 });
  try { fs.chmodSync(KEY_FILE, 0o600); } catch { /* ignore */ }
  const fp = crypto.createHash('sha256').update(pem).digest('hex').slice(0, 16);
  const hint = 'SHA256:' + fp;
  log('已保存异地备份私钥（' + hint + '）', 'panel');
  return { keyHint: hint };
}

function fingerprint() {
  try {
    const pem = fs.readFileSync(KEY_FILE, 'utf8');
    return 'SHA256:' + crypto.createHash('sha256').update(pem).digest('hex').slice(0, 16);
  } catch {
    return '';
  }
}

/** 测试：能登录 → 能建目录 → 目录可写。 */
async function test(cfg0) {
  const cfg = validate(cfg0);
  requireReady(cfg);
  const who = await runSsh(cfg, ['echo', 'cfp-ok'], { timeout: 15000 });
  if (who.code !== 0) return { ok: false, error: '连不上：' + sshErr(who) };
  if (!/cfp-ok/.test(who.out)) return { ok: false, error: '连上了但没拿到预期回显（远端可能往 stdout 打了提示）' };
  const mk = await runSsh(cfg, ['mkdir', '-p', cfg.dir], { timeout: 15000 });
  if (mk.code !== 0) return { ok: false, error: '目录建不了：' + sshErr(mk) };
  const probe = path.posix.join(cfg.dir, 'cfp-probe.txt');
  const wr = await runSsh(cfg, ['dd', 'of=' + probe, 'status=none'], { timeout: 15000, input: 'ok ' + new Date().toISOString() + '\n' });
  if (wr.code !== 0) return { ok: false, error: '目录不可写：' + sshErr(wr) };
  return { ok: true, message: `连通正常：${cfg.user}@${cfg.host}:${cfg.port} 可写 ${cfg.dir}` };
}

function tarPack(file) {
  return new Promise((resolve) => {
    // audit/ 也一起带走：审计日志是「谁在什么时候改了什么」的唯一凭据，
    // 机器整机丢失时它比 state.json 还难重建（state 有 backups 快照，审计没有）。
    const items = ['state.json', 'sessions.json', 'backups', 'config', 'audit']
      .filter((f) => fs.existsSync(path.join(DATA_DIR, f)));
    if (!items.length) return resolve({ code: -1, err: 'data 目录里没有可备份的文件' });
    const ch = spawn('tar', ['-czf', file, '-C', DATA_DIR].concat(items), { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    ch.stderr.on('data', (d) => { err += d.toString(); });
    ch.on('error', (e) => resolve({ code: -1, err: '启动 tar 失败：' + e.message }));
    ch.on('close', (code) => resolve({ code, err, items }));
  });
}

/** 立刻备份一次。成功返回 { ok, name, size, remote, pruned }。 */
async function backup(cfg0) {
  const cfg = validate(cfg0);
  requireReady(cfg);
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const name = 'cfp-' + ts + '.tgz';
  const tmp = path.join(TMP_DIR, name);
  const packed = await tarPack(tmp);
  if (packed.code !== 0) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw new Error('打包失败：' + String(packed.err || packed.code).replace(/\s+/g, ' ').slice(0, 200));
  }
  let size = 0;
  try { size = fs.statSync(tmp).size; } catch { /* ignore */ }
  if (!size) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } throw new Error('打包出来的文件是空的'); }

  const mk = await runSsh(cfg, ['mkdir', '-p', cfg.dir], { timeout: 20000 });
  if (mk.code !== 0) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } throw new Error('远端目录建不了：' + sshErr(mk)); }

  const remote = path.posix.join(cfg.dir, name);
  const put = await runSsh(cfg, ['dd', 'of=' + remote, 'status=none'], { file: tmp, timeout: 180000 });
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  if (put.code !== 0) throw new Error('上传失败：' + sshErr(put));

  // 校验字节数（网络截断靠这个发现）
  const wc = await runSsh(cfg, ['wc', '-c', remote], { timeout: 20000 });
  const got = Number(String(wc.out || '').trim().split(/\s+/)[0]) || 0;
  if (wc.code !== 0 || got !== size) throw new Error(`上传后字节数对不上（本地 ${size}，远端 ${got || '读不到'}）`);

  // 备份里有 state.json（CF token、口令 hash、通道密钥都在里面），远端必须是 600：
  // dd 建出来的默认是 644，同机其他账号能直接读走。收不紧就当这次备份失败。
  const cm = await runSsh(cfg, ['chmod', '600', remote], { timeout: 20000 });
  if (cm.code !== 0) throw new Error('远端权限收紧失败（备份含敏感数据，不接受留 644）：' + sshErr(cm));

  // 远端保留最近 keep 份
  let pruned = 0;
  const ls = await runSsh(cfg, ['ls', '-1', cfg.dir], { timeout: 20000 });
  if (ls.code === 0) {
    const files = String(ls.out || '').split('\n').map((s) => s.trim()).filter((f) => NAME_RE.test(f)).sort().reverse();
    const dead = files.slice(cfg.keep);
    if (dead.length) {
      const rm = await runSsh(cfg, ['rm', '-f'].concat(dead.map((f) => path.posix.join(cfg.dir, f))), { timeout: 20000 });
      if (rm.code === 0) pruned = dead.length;
    }
  }
  // 体积骤降 = 数据可能悄悄少了（backups/ 被轮转清空、state 变空、audit 归档）。
  // 备份本身是成功的，所以不当失败处理，但必须喊一声 —— 静默变小的备份最像「没事」。
  const prevSize = Number(cfg.lastSize) || 0;
  let shrinkPct = 0;
  if (prevSize > 0 && size < prevSize * 0.6) {
    shrinkPct = Math.round((1 - size / prevSize) * 100);
    try {
      require('./notify').notify('remoteBackup', '异地备份包体积骤降',
        `本次 ${(size / 1048576).toFixed(2)} MB，上次 ${(prevSize / 1048576).toFixed(2)} MB，少了 ${shrinkPct}%。\n\n` +
        '包变小通常意味着数据少了（backups/ 被轮转、state 变空、audit 归档）。本次备份本身成功，' +
        '但这个包要当「可疑包」看：去目标机 tar tzf 确认里面东西齐不齐。').catch(() => {});
    } catch { /* 通知失败不影响备份结论 */ }
  }
  return { ok: true, name, size, remote, pruned, shrinkPct };
}

/**
 * 定时器：每 10 分钟看一眼，到了间隔就推一次。
 * getCfg 返回当前配置；onResult(ok, msg, size) 由调用方写回 state（这里不碰 state）。
 */
let started = false;
function startScheduler(getCfg, onResult) {
  if (started) return false;
  started = true;
  let running = false;
  setInterval(async () => {
    if (running) return;
    let cfg;
    try { cfg = validate(getCfg() || {}); } catch { return; }
    if (!cfg.enabled || !cfg.host || !hasKey()) return;
    const last = Number(cfg.lastRunAt) || 0;
    if (Date.now() - last < cfg.hours * 3600 * 1000) return;
    running = true;
    try {
      const r = await backup(cfg);
      const mb = (r.size / 1048576).toFixed(2);
      await onResult(true, `已推送 ${r.name}（${mb} MB）` + (r.pruned ? `，远端清了 ${r.pruned} 份旧备份` : ''), r.size);
    } catch (e) {
      await onResult(false, e.message, 0);
    } finally {
      running = false;
    }
  }, 10 * 60 * 1000).unref();
  return true;
}

module.exports = { defaults, validate, hasKey, keyPath, fingerprint, saveKey, test, backup, startScheduler };
