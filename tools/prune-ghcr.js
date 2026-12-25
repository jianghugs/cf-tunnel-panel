#!/usr/bin/env node
'use strict';
/**
 * 清理 GHCR 旧 package versions，只保留最新 N 个版本镜像（连同它们的附属版本）。
 *
 * 为什么需要：release.yml 每次 buildx 推镜像会额外产生 4 个 untagged 的 attestation / manifest
 * 附属版本（2026-12-24 手动清过一次，875 个里删了 860 个）。只删带版本 tag 的条目会留下一堆孤儿。
 *
 * 用法：
 *   GH_TOKEN=<有 delete:packages 的 PAT> node tools/prune-ghcr.js [--dry] [--keep=3]
 * 选项：
 *   --dry      只列出要删的，不真删
 *   --keep=N   保留最新 N 个版本（默认 3）
 * 环境变量：
 *   GH_TOKEN   GitHub PAT（需要 read:packages + delete:packages）
 *   GH_OWNER   默认 jianghugs；GH_PACKAGE 默认 cf-tunnel-panel
 */

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const argVal = (k, d) => {
  const hit = args.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : d;
};
const KEEP = Math.max(1, Number(argVal('keep', '3')) || 3);
const OWNER = process.env.GH_OWNER || argVal('owner', 'jianghugs');
const PKG = process.env.GH_PACKAGE || argVal('package', 'cf-tunnel-panel');
const TOKEN = process.env.GH_TOKEN || argVal('token', '');
if (!TOKEN) { console.error('缺少 GH_TOKEN（需要 read:packages + delete:packages 的 PAT）'); process.exit(2); }

const ts = (s) => Date.parse(s) || 0;
const tagsOf = (v) => (v.metadata && v.metadata.container && v.metadata.container.tags) || [];
// 版本主 tag：形如 v0.29.175 或 0.29.175（排除 latest / 0.29 这种浮动别名）
const verOf = (v) => {
  for (const t of tagsOf(v)) if (/^v?\d+\.\d+\.\d+$/.test(t)) return t;
  return null;
};

async function req(url, method = 'GET') {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const r = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json' },
    });
    if (r.status === 404) return { status: 404, body: null };
    if (r.status === 403 || r.status === 429) {
      if (attempt < 3) { await new Promise((res) => setTimeout(res, 1500 * (attempt + 1))); continue; }
    }
    if (r.status >= 200 && r.status < 300) {
      return { status: r.status, body: method === 'DELETE' ? null : await r.json(), link: r.headers.get('link') || '' };
    }
    const txt = await r.text().catch(() => '');
    return { status: r.status, body: txt.slice(0, 200) };
  }
  return { status: 429, body: 'rate limited' };
}

(async () => {
  const all = [];
  let url = `https://api.github.com/users/${OWNER}/packages/container/${encodeURIComponent(PKG)}/versions?per_page=100`;
  while (url) {
    const r = await req(url);
    if (r.status !== 200 || !Array.isArray(r.body)) {
      console.error(`拉取版本失败：HTTP ${r.status} ${typeof r.body === 'string' ? r.body : JSON.stringify(r.body).slice(0, 200)}`);
      process.exit(1);
    }
    all.push(...r.body);
    const m = (r.link || '').match(/<([^>]+)>;\s*rel="next"/);
    url = m ? m[1] : '';
  }
  // 按创建时间倒序找最新 KEEP 个「带版本号 tag」的版本，它们前后 15 秒内的附属版本一并保留
  const tagged = all.filter((v) => verOf(v)).sort((a, b) => ts(b.created_at) - ts(a.created_at));
  const centers = [];
  for (const v of tagged) {
    if (!centers.some((c) => c.ver === verOf(v))) centers.push({ ver: verOf(v), at: ts(v.created_at) });
    if (centers.length >= KEEP) break;
  }
  if (!centers.length) { console.log('没有带版本号的镜像，什么都不删（保守处理）'); return; }
  const keep = new Set();
  for (const v of all) {
    if (centers.some((c) => Math.abs(ts(v.created_at) - c.at) <= 15000)) keep.add(v.id);
  }
  const del = all.filter((v) => !keep.has(v.id)).map((v) => v.id);
  console.log(`保留版本: ${centers.map((c) => c.ver).join(', ')}；总 ${all.length}，保留 ${keep.size}，待删 ${del.length}${DRY ? '（--dry）' : ''}`);
  if (DRY || !del.length) return;
  let ok = 0, fail = 0;
  const queue = del.slice();
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const id = queue.shift();
      const r = await req(`https://api.github.com/users/${OWNER}/packages/container/${encodeURIComponent(PKG)}/versions/${id}`, 'DELETE');
      if (r.status === 204 || r.status === 404) ok += 1;
      else { fail += 1; console.log(`删除失败 id=${id} HTTP ${r.status}`); }
    }
  }));
  console.log(`GHCR 清理完成：删除 ${ok}，失败 ${fail}`);
  if (fail) process.exit(1);
})().catch((e) => { console.error(e.message || e); process.exit(1); });
