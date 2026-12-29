import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cfp-unit-banstats-'));

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { collectBanStats } = require('../src/core/banstats.js');

const NOW = Date.UTC(2026, 11, 30, 0, 0, 0);
const TARGET = '203.0.113.5';
const OTHER = '198.51.100.9';

function logLine(tsMs, cip, uri = '/x', logger = 'http.log.access') {
  return JSON.stringify({
    level: 'info', ts: tsMs / 1000, logger, msg: 'handled request',
    request: { client_ip: cip, remote_ip: '127.0.0.1', method: 'GET', host: 'example.test', uri },
  });
}

test('collectBanStats：24h 窗口跨当前文件 + 轮转 gz，真实 IP 精确计数', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfp-ban-'));
  const logFile = path.join(dir, 'access.log');
  const lines = [
    logLine(NOW - 30 * 3600e3, TARGET, '/too-old'),            // 超出 24h：不计
    logLine(NOW - 4 * 3600e3, TARGET, '/recent'),              // 当前文件内：计
    logLine(NOW - 5 * 60e3, OTHER, '/other'),                  // 其他 IP：只进它自己的计数
    logLine(NOW - 2 * 60e3, '203.0.113.50', '/prefix-lookalike'), // 前缀像但不是同一 IP：不计给 TARGET
    logLine(NOW - 3 * 60e3, OTHER, '/203.0.113.5'),            // 只有 URI 含目标 IP：不计给 TARGET
    logLine(NOW - 6 * 60e3, TARGET, '/not-access', 'tls'),     // 非访问日志：不计
    'not json at all',
  ];
  // 塞 2.2MB 其它行在目标行之后：旧实现只读尾部 2MB 时会把上面的 /recent 漏掉
  for (let i = 0; i < 11000; i += 1) {
    lines.push(logLine(NOW - 10 * 60e3 + i, '192.0.2.77', '/filler-' + 'x'.repeat(170)));
  }
  fs.writeFileSync(logFile, lines.join('\n') + '\n');
  assert.ok(fs.statSync(logFile).size > 2 * 1024 * 1024, '测试前提：当前日志要大于旧实现的 2MB 尾部窗口');

  const gzFile = path.join(dir, 'access-2026-12-29T02-38-52.340-size.log.gz');
  fs.writeFileSync(gzFile, zlib.gzipSync([
    logLine(NOW - 25 * 3600e3, TARGET, '/gz-too-old'),         // 超出窗口：不计
    logLine(NOW - 2 * 3600e3, TARGET, '/gz-recent'),           // 轮转档内且窗口内：计
  ].join('\n') + '\n'));
  fs.utimesSync(gzFile, new Date(NOW - 3600e3), new Date(NOW - 3600e3));

  // 轮转时间早于窗口的旧档即使内容里有“新”时间戳也不该被信任/扫描（真实日志里也不会出现）
  const oldGz = path.join(dir, 'access-2026-12-28T00-00-00.000-size.log.gz');
  fs.writeFileSync(oldGz, zlib.gzipSync(logLine(NOW - 5 * 3600e3, TARGET, '/old-archive') + '\n'));
  fs.utimesSync(oldGz, new Date(NOW - 48 * 3600e3), new Date(NOW - 48 * 3600e3));

  const stats = await collectBanStats([TARGET, OTHER], { now: NOW, ttlMs: 0, logFile });
  assert.deepEqual(stats.get(TARGET), { total24h: 2, lastTs: NOW - 2 * 3600e3 }, '当前文件 1 条 + 轮转档 1 条，最后时间取较新的轮转档记录');
  assert.deepEqual(stats.get(OTHER), { total24h: 2, lastTs: NOW - 3 * 60e3 }, 'OTHER 的两条都算它自己；URI 里的 TARGET 不算到 TARGET 头上');
});

test('collectBanStats：空列表直接返回，不碰日志；TTL 内走缓存', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfp-ban-'));
  const logFile = path.join(dir, 'access.log');
  fs.writeFileSync(logFile, logLine(NOW - 1000, TARGET) + '\n');
  const empty = await collectBanStats([], { now: NOW, logFile });
  assert.equal(empty.size, 0);

  const a = await collectBanStats([TARGET], { now: NOW, ttlMs: 60000, logFile });
  assert.equal(a.get(TARGET).total24h, 1);
  fs.appendFileSync(logFile, logLine(NOW - 500, TARGET) + '\n');
  const cached = await collectBanStats([TARGET], { now: NOW, ttlMs: 60000, logFile });
  assert.equal(cached.get(TARGET).total24h, 1, 'TTL 内应返回缓存结果');
  const fresh = await collectBanStats([TARGET], { now: NOW, ttlMs: 0, logFile });
  assert.equal(fresh.get(TARGET).total24h, 2, 'ttlMs=0 应重新扫描');
});
