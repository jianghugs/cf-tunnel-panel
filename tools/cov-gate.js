#!/usr/bin/env node
'use strict';
/**
 * 单测覆盖率门禁
 *
 * 为什么要有这个：tools/coverage.sh 只把数字打在屏幕上，没人盯着就等于没有。
 * 这个脚本把「现在多少」跟 test/coverage-baseline.json 里的基线比，掉了就退 1，
 * CI 才有办法在 PR 上拦住「顺手删了两个单测」这种事。
 *
 * 基线怎么更新：确认覆盖率是有意提升/调整的，改 test/coverage-baseline.json 里的数字，跟代码一起提交。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SUM = path.join(ROOT, 'coverage', 'coverage-summary.json');
const BASE = path.join(ROOT, 'test', 'coverage-baseline.json');

if (!fs.existsSync(SUM)) {
  console.error('✗ 找不到 coverage/coverage-summary.json —— 先跑 bash tools/coverage.sh');
  process.exit(2);
}
if (!fs.existsSync(BASE)) {
  console.error('✗ 找不到 test/coverage-baseline.json');
  process.exit(2);
}

const base = JSON.parse(fs.readFileSync(BASE, 'utf8'));
const total = (JSON.parse(fs.readFileSync(SUM, 'utf8')).total) || {};
const tol = Number(base.tolerance == null ? 1 : base.tolerance);

const rows = [];
let bad = 0;
for (const key of ['lines', 'functions', 'branches']) {
  const want = Number(base[key]);
  if (!Number.isFinite(want)) continue;
  const node = total[key] || {};
  const got = Number(node.pct);
  const floor = Math.max(0, want - tol);
  const ok = Number.isFinite(got) && got >= floor;
  if (!ok) bad++;
  rows.push(`${ok ? '✓' : '✗'} ${key.padEnd(9)} ${String(got).padStart(6)}%  基线 ${want}%（下限 ${floor.toFixed(2)}%，容差 ${tol}）`);
}

console.log('单测覆盖率门禁（c8，仅统计 src/core 四个纯函数模块）');
for (const r of rows) console.log('  ' + r);

if (bad) {
  console.error(`\n✗ ${bad} 项低于基线下限。确实是新增代码没配测试就把基线往下调，并把原因写进提交信息。`);
  process.exit(1);
}
console.log('\n✓ 覆盖率不低于基线');
