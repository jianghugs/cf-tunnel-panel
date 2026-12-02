#!/usr/bin/env node
'use strict';
/**
 * 清理审计日志里的「探针噪音」行。
 *
 * 背景：v0.29.91 起 Caddy 每 2 秒探一次 /api/slot-health 判活，但审计到 v0.29.99
 * 才把这个路径加进白名单 —— 中间那几天的日文件里 95% 的行都是它，既把真正的
 * 审计记录挤到看不清，又会让「单文件超 8MB 截断成最后 5000 行」先丢掉有用的部分。
 *
 * 用法：
 *   bash tools/node.sh tools/prune-audit.js            # 预览，不改文件
 *   bash tools/node.sh tools/prune-audit.js --apply    # 真删（先备份到 data/backups/audit-prune-<时间>/）
 */
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../src/core/paths');

// 只清「已知的探针/健康检查」路径。别把 /api/alerts/hook 之类也算噪音：
// 那是外部告警系统的真实调用记录，删掉就查不到「谁在什么时候报过警」。
const NOISE = new Set(['/api/slot-health']);
const APPLY = process.argv.includes('--apply');
const DIR = path.join(DATA_DIR, 'audit');

function main() {
  let files;
  try {
    files = fs.readdirSync(DIR).filter((f) => /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
  } catch {
    console.log('没有审计目录：' + DIR);
    return;
  }
  let totalLines = 0, totalNoise = 0, touched = 0;
  for (const f of files) {
    const full = path.join(DIR, f);
    let text;
    try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
    const lines = text.split('\n').filter(Boolean);
    const keep = [];
    let noise = 0;
    for (const l of lines) {
      let o = null;
      try { o = JSON.parse(l); } catch { keep.push(l); continue; }   // 解析不了的行原样留着，不静默丢
      if (o && NOISE.has(String(o.path || ''))) { noise += 1; continue; }
      keep.push(l);
    }
    totalLines += lines.length;
    totalNoise += noise;
    if (!noise) { console.log(`  ${f}  干净（${keep.length} 行）`); continue; }
    touched += 1;
    const before = fs.statSync(full).size;
    const body = keep.length ? keep.join('\n') + '\n' : '';
    console.log(`  ${f}  保留 ${keep.length} 行 / 删 ${noise} 行探针  ${(before / 1024).toFixed(0)}KB → ${(Buffer.byteLength(body) / 1024).toFixed(0)}KB`);
    if (!APPLY) continue;
    const bak = path.join(DATA_DIR, 'backups', 'audit-prune-' + Date.now(), f);
    fs.mkdirSync(path.dirname(bak), { recursive: true });
    fs.copyFileSync(full, bak);
    const tmp = full + '.prune.tmp';
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, full);
  }
  const tail = APPLY ? `已清理 ${touched} 个文件（备份在 data/backups/audit-prune-*）` : '这是预览，加 --apply 才会真删';
  console.log(`\n共 ${files.length} 个文件 / ${totalLines} 行，其中探针噪音 ${totalNoise} 行；${tail}`);
}
main();
