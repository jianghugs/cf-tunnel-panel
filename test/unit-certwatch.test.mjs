import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// certwatch 会在 DATA_DIR 下读写缓存；测试给个临时目录，别碰真实 data
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfp-certwatch-'));
process.env.DATA_DIR = tmp;

const cw = require('../src/core/certwatch.js');

const pad2 = (n) => (n < 10 ? '0' + n : String(n));
const dayStr = (offsetDays) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

// daysUntil 是「域名到期」整块的基础：这里最容易出的错是拿 UTC 零点去减本地零点，
// 结果到期日差一天，用户看到「还剩 0 天」却还没到期（或者反过来）。
test('daysUntil：按本地零点算，不差一天', () => {
  assert.equal(cw.daysUntil(dayStr(30)), 30);
  assert.equal(cw.daysUntil(dayStr(1)), 1);
  assert.equal(cw.daysUntil(dayStr(-1)), -1, '昨天到期就是 -1');
  assert.equal(cw.daysUntil('2000-01-01') < -3650, true);
});

test('daysUntil：认 ISO 串，不认乱码', () => {
  const iso = new Date(Date.now() + 10 * 86400000).toISOString();
  const d = cw.daysUntil(iso);
  assert.ok(d === 9 || d === 10, `ISO 串应换算成 9~10 天，实际 ${d}`);
  assert.equal(cw.daysUntil(''), null);
  assert.equal(cw.daysUntil(null), null);
  assert.equal(cw.daysUntil(undefined), null);
  assert.equal(cw.daysUntil('不是日期'), null);
  assert.equal(cw.daysUntil(123), null, '裸数字不当时间戳用');
});

test('阈值是有意义的组合：先提醒(warn) 再严重(fail)', () => {
  assert.equal(cw.WARN_DAYS, 30);
  assert.equal(cw.FAIL_DAYS, 7);
  assert.ok(cw.WARN_DAYS > cw.FAIL_DAYS && cw.FAIL_DAYS > 0);
  assert.ok(cw.TICK_MS >= 3600e3, '检查间隔不该比 1 小时还短');
});
