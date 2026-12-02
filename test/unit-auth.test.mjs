import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// auth.js 加载时会读到 data/ 下的 state，指到临时空目录，别碰真实数据
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cfp-unit-auth-'));

const require = createRequire(import.meta.url);
const { clientIpOf } = require('../src/core/auth.js');

// 这些用例的来历（v0.29.95）：clientIpOf 原来无条件信 X-Forwarded-For 首段，
// 而面板端口是 0.0.0.0 监听的 —— 局域网里任何人直连 8090/8095、每次编一个假 IP，
// 就能把「10 分钟错 8 次就锁」绕得干干净净（实测：伪造 3 个 IP，三个都还是「还剩 7 次」）。

const req = (peer, xff) => ({
  socket: { remoteAddress: peer },
  headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
});

test('clientIpOf：直连时不看 X-Forwarded-For（伪造无效）', () => {
  assert.equal(clientIpOf(req('192.168.0.55', '1.2.3.4')), '192.168.0.55', '对端不是回环 → 用 socket 地址');
  assert.equal(clientIpOf(req('::ffff:192.168.0.55', '1.2.3.4')), '192.168.0.55', 'IPv4-mapped IPv6 要还原');
  assert.equal(clientIpOf(req('203.0.113.7', '10.0.0.1, 10.0.0.2')), '203.0.113.7');
});

test('clientIpOf：经本机反代时才用 X-Forwarded-For 首段', () => {
  assert.equal(clientIpOf(req('127.0.0.1', '203.0.113.9')), '203.0.113.9');
  assert.equal(clientIpOf(req('::1', '203.0.113.9, 10.0.0.1')), '203.0.113.9', '取首段（Caddy 已按 trusted_proxies 清洗过）');
});

test('clientIpOf：回环且没有 XFF 时用 socket 地址', () => {
  assert.equal(clientIpOf(req('127.0.0.1')), '127.0.0.1');
  assert.equal(clientIpOf({ socket: {}, headers: {} }), 'unknown', '连 socket 都没有时给 unknown，不能崩');
});
