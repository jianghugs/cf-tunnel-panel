#!/usr/bin/env node
'use strict';
/**
 * 清理 Docker Hub 仓库的旧版本 tag，只保留最新 N 个版本（含其 vX.Y.Z / X.Y.Z 两种写法）和浮动别名（latest、0.29 等）。
 *
 * 用法：
 *   node tools/prune-dockerhub.js [--dry] [--keep=3]
 * 鉴权（按顺序找）：
 *   1) 环境变量 DOCKERHUB_JWT（已是 JWT 直接用）
 *   2) 环境变量 DOCKERHUB_TOKEN / DOCKERHUB_PASSWORD + DOCKERHUB_USERNAME（默认 jianghugs）→ 换 JWT
 *   3) 本机 docker 已登录的凭据 ~/.docker/config.json（本地手动跑最省事）
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const argVal = (k, d) => {
  const hit = args.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : d;
};
const KEEP = Math.max(1, Number(argVal('keep', '3')) || 3);
const REPO = process.env.DH_REPO || argVal('repo', 'jianghugs/cf-tunnel-panel');

function cmpVer(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pb[i] || 0) - (pa[i] || 0); }
  return 0;
}
const verOf = (name) => {
  const m = /^v?(\d+\.\d+\.\d+)$/.exec(name);
  return m ? m[1] : null;
};

async function getToken() {
  if (process.env.DOCKERHUB_JWT) return process.env.DOCKERHUB_JWT;
  let user = process.env.DOCKERHUB_USERNAME || REPO.split('/')[0];
  let pass = process.env.DOCKERHUB_PASSWORD || '';
  if (process.env.DOCKERHUB_TOKEN) {
    // Hub login 接受 password 或 PAT；统一传给 password 字段
    pass = process.env.DOCKERHUB_TOKEN;
  }
  if (!pass) {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.docker', 'config.json'), 'utf8'));
      const auth = cfg.auths && cfg.auths['https://index.docker.io/v1/'] && cfg.auths['https://index.docker.io/v1/'].auth;
      if (auth) { const [u, p] = Buffer.from(auth, 'base64').toString('utf8').split(':'); user = user || u; pass = p || ''; if (!process.env.DOCKERHUB_USERNAME) user = u; }
    } catch { /* ignore */ }
  }
  if (!pass) throw new Error('没有 Docker Hub 凭据（设 DOCKERHUB_TOKEN 或先 docker login）');
  const r = await fetch('https://hub.docker.com/v2/users/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user, password: pass }),
  });
  if (!r.ok) throw new Error(`Docker Hub 登录失败：HTTP ${r.status}`);
  return (await r.json()).token;
}

(async () => {
  const token = await getToken();
  const names = [];
  let url = `https://hub.docker.com/v2/repositories/${REPO}/tags?page_size=100`;
  while (url) {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`列 tags 失败：HTTP ${r.status}`);
    const d = await r.json();
    for (const t of d.results || []) names.push(t.name);
    url = d.next || '';
  }
  // 最新 KEEP 个版本号
  const vers = [...new Set(names.map(verOf).filter(Boolean))].sort(cmpVer).slice(0, KEEP);
  const keep = new Set(vers);
  const del = names.filter((n) => { const v = verOf(n); return v ? !keep.has(v) : false; });
  console.log(`保留版本: ${vers.join(', ')}（含浮动别名 latest/0.29 等）；总 ${names.length}，待删 ${del.length}${DRY ? '（--dry）' : ''}`);
  if (DRY || !del.length) return;
  let ok = 0, fail = 0;
  for (const n of del) {
    const r = await fetch(`https://hub.docker.com/v2/repositories/${REPO}/tags/${encodeURIComponent(n)}/`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
    });
    if (r.status === 204 || r.status === 404) ok += 1;
    else { fail += 1; console.log(`删除失败 ${n}: HTTP ${r.status}`); }
  }
  console.log(`Docker Hub 清理完成：删除 ${ok}，失败 ${fail}`);
  if (fail) process.exit(1);
})().catch((e) => { console.error(e.message || e); process.exit(1); });
