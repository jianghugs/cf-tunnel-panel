import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// hitstats 读 DATA_DIR/caddy-logs/access.log，路径在 require 时就定下来了 → 必须先设环境变量
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfp-hitstats-'));
process.env.DATA_DIR = tmp;
fs.mkdirSync(path.join(tmp, 'caddy-logs'), { recursive: true });
const LOG = path.join(tmp, 'caddy-logs', 'access.log');

const hitstats = require('../src/core/hitstats.js');

const nowSec = () => Date.now() / 1000;
const line = (uri, status, ts) => JSON.stringify({
  level: 'info',
  ts,
  logger: 'http.log.access.log0',
  msg: 'handled request',
  request: { remote_ip: '1.2.3.4', host: 'panel.example.com', method: 'GET', uri },
  status,
  duration: 0.01,
  size: 100,
}) + '\n';
const totalOf = (o) => o.buckets.reduce((s, b) => s + b.total, 0);
const errOf = (o) => o.buckets.reduce((s, b) => s + b.err, 0);

test('只消费完整行：半行不会先被算一次、补齐后又算一次', () => {
  const ts = nowSec() - 40;
  // 三条完整行 + 一条被截断的半行（Caddy 正在往里写的那一刻就是这个样子）
  fs.writeFileSync(LOG, line('/a', 200, ts) + line('/b', 404, ts) + line('/c', 500, ts) + '{"half":');
  assert.equal(hitstats.init(), true);
  const r1 = hitstats.tick();
  assert.equal(r1.ok, true);
  assert.equal(totalOf(hitstats.hourBuckets(2)), 3, '半行不该被解析');

  // 把那一行补完（它本身不是访问行），再追加一条真的访问行
  fs.appendFileSync(LOG, 'true}\n' + line('/d', 200, ts));
  hitstats.tick();
  assert.equal(totalOf(hitstats.hourBuckets(2)), 4, '补完的半行不计、新的那条只计一次');
});

test('4xx/5xx 分别计数', () => {
  assert.equal(totalOf(hitstats.hourBuckets(2)), 4);
  assert.equal(errOf(hitstats.hourBuckets(2)), 2, '一条 404 + 一条 500');
});

test('文件被截断（轮转）时从新文件开头重算，不会因为 size 变小就卡死', () => {
  fs.writeFileSync(LOG, line('/e', 200, nowSec() - 20));
  const r = hitstats.tick();
  assert.equal(r.mode, 'rotate');
  assert.equal(totalOf(hitstats.hourBuckets(2)), 5);
});

test('一次性分享单独归组，不混进「未匹配」', () => {
  const ts = nowSec() - 10;
  fs.appendFileSync(LOG, line('/s/abcd1234', 200, ts) + line('/s/abcd1234/x', 200, ts) + line('/nope', 200, ts));
  hitstats.tick();
  const g = hitstats.pathGroups(2);
  const share = g.groups.find((x) => x.name === '一次性分享');
  assert.ok(share, '/s/* 必须单独成组，否则「未匹配」会虚高');
  assert.equal(share.total, 2);
  // 这个测试没有规则表，所以 /a /b /c /d /e /nope 六条都算未匹配
  assert.equal(g.unmatched.total, 6, '未匹配只统计真正没命中规则的，不含分享');
});

test('7 天口径：只留计数，延迟字段一律 null（前端显示「—」）', () => {
  const s = hitstats.ruleStats(24);
  assert.equal(s.agg, true);
  assert.equal(s.note, '小时聚合（不保留延迟明细）');
  assert.equal(s.sampled, 0);
  for (const r of s.routes) {
    assert.equal(r.p50, null);
    assert.equal(r.p95, null);
    assert.equal(r.max, null);
    assert.equal(r.bytes, null);
  }
  assert.equal(hitstats.RETAIN_DAYS, 30);
  assert.equal(hitstats.MAX_HOURS, 168);
});

test('统计信息指向自己的临时目录（不碰真实 data）', () => {
  const st = hitstats.stats();
  assert.equal(st.ok, true);
  assert.ok(st.dir.startsWith(tmp), '必须在临时目录里跑');
  assert.equal(st.retainDays, 30);
});
