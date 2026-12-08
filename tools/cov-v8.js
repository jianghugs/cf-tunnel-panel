#!/usr/bin/env node
'use strict';
/**
 * 用 Node 自带的 NODE_V8_COVERAGE 算「服务端真实行覆盖」。
 *
 * 为什么不用 c8 报测试文件：这个项目的价值在**服务端真的执行了哪些行**，
 * 而 c8 默认只看被 require 进来的模块、且只统计 test 进程里跑过的部分；
 * 直接让面板进程吐 V8 coverage、再按被访问到的行算，才是用户点下去真正跑过什么。
 *
 * 用法：
 *   NODE_V8_COVERAGE=/tmp/cov node src/server.js        （或 docker run -e NODE_V8_COVERAGE=…）
 *   node tools/cov-v8.js /tmp/cov [--min=60] [--top=25]
 * 目录里可能有进程崩溃留下的半截文件，解析失败的直接跳过、不中断统计。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const dir = process.argv[2];
const argOf = (k, dflt) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? Number(hit.split('=')[1]) : dflt;
};
const MIN = argOf('min', 0);
const TOP = argOf('top', 25);
if (!dir || !fs.existsSync(dir)) {
  console.error('用法：node tools/cov-v8.js <NODE_V8_COVERAGE 目录> [--min=60] [--top=25]');
  process.exit(2);
}

/** url → 仓库内相对路径（容器里是 /app/src/…，本机是 …/src/…） */
function relOf(url) {
  if (!/^file:|^\//.test(url)) return null;
  const m = String(url).match(/[\\/](src[\\/].+)$/);
  if (!m) return null;
  return m[1].replace(/\\/g, '/');
}

const files = new Map(); // rel → { lines:Set, total, covered, fns, fnsCovered }

function load(rel) {
  if (!files.has(rel)) {
    let total = 0;
    try {
      const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      total = txt.split('\n').length;
    } catch (e) { total = 0; }
    files.set(rel, { lines: new Set(), total, fns: 0, fnsCovered: 0 });
  }
  return files.get(rel);
}

let bad = 0;
let dumps = 0;
for (const f of fs.readdirSync(dir)) {
  if (!/^coverage-.*\.json$/.test(f)) continue;
  let json = null;
  try { json = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { bad += 1; continue; }
  dumps += 1;
  for (const r of json.result || []) {
    const rel = relOf(r.url);
    if (!rel) continue;
    const rec = load(rel);
    // 取源码算「偏移 → 行号」
    let src = '';
    try { src = fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { continue; }
    const lineStarts = [0];
    for (let i = 0; i < src.length; i += 1) if (src[i] === '\n') lineStarts.push(i + 1);
    const lineOf = (off) => {
      let lo = 0; let hi = lineStarts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= off) lo = mid; else hi = mid - 1; }
      return lo + 1;
    };
    // V8 的 ranges 是嵌套的：内层 count=0 表示「外层进了、这块没进」。
    // 所以一行是否算覆盖，要看**包含它的最内层 range** 的 count，不能只看外层。
    const RR = [];
    for (const fn of r.functions || []) {
      rec.fns += 1;
      if ((fn.ranges || []).some((x) => x.count > 0)) rec.fnsCovered += 1;
      for (const x of fn.ranges || []) RR.push(x);
    }
    RR.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    const starts = RR.map((x) => x.startOffset);
    const countAt = (off) => {
      let lo = 0; let hi = starts.length - 1; let idx = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= off) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
      // 从最后一个「起点 ≤ off」往回找第一条真正包含 off 的（越靠后越内层）
      for (let i = idx; i >= 0 && i > idx - 40; i -= 1) {
        if (RR[i].endOffset > off) return RR[i].count;
      }
      return 0;
    };
    const nLines = lineStarts.length;
    for (let ln = 1; ln <= nLines; ln += 1) {
      const off = lineStarts[ln - 1];
      if (countAt(off) > 0) rec.lines.add(ln);
    }
  }
}

if (!files.size) {
  console.error(`没在 ${dir} 里找到 src/ 的 coverage（${dumps} 个文件，坏文件 ${bad} 个）`);
  process.exit(2);
}
const rows = [];
let sumLines = 0; let sumCov = 0; let sumFn = 0; let sumFnCov = 0;
for (const [rel, r] of files) {
  const cov = r.lines.size;
  const pct = r.total ? (cov / r.total) * 100 : 0;
  sumLines += r.total; sumCov += cov; sumFn += r.fns; sumFnCov += r.fnsCovered;
  rows.push({ rel, cov, total: r.total, pct, fns: r.fns, fnsCovered: r.fnsCovered });
}
rows.sort((a, b) => a.pct - b.pct);
const totalPct = sumLines ? (sumCov / sumLines) * 100 : 0;
const fnPct = sumFn ? (sumFnCov / sumFn) * 100 : 0;

console.log(`\n服务端覆盖率（${dumps} 份 V8 dump，坏文件 ${bad} 个）`);
console.log(`总计：行 ${sumCov}/${sumLines} = ${totalPct.toFixed(1)}%   函数 ${sumFnCov}/${sumFn} = ${fnPct.toFixed(1)}%\n`);
console.log('覆盖最低的模块：');
for (const r of rows.slice(0, TOP)) {
  console.log(`  ${r.pct.toFixed(1).padStart(5)}%  行 ${String(r.cov).padStart(4)}/${String(r.total).padEnd(5)} 函数 ${String(r.fnsCovered).padStart(3)}/${String(r.fns).padEnd(4)} ${r.rel}`);
}
const uncovered = rows.filter((r) => r.cov === 0);
if (uncovered.length) {
  console.log(`\n一行都没跑到的（${uncovered.length} 个）：`);
  for (const r of uncovered.slice(0, TOP)) console.log(`  ${r.rel}（${r.total} 行）`);
}
if (MIN > 0 && totalPct < MIN) {
  console.error(`\n❌ 行覆盖 ${totalPct.toFixed(1)}% 低于阈值 ${MIN}%`);
  process.exit(1);
}
