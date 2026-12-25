import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cfp-unit-'));
process.env.CADDY_RATELIMIT = '1';

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { parseCidrs } = require('../src/core/util.js');

test('parseCidrs：正常 IPv4 / CIDR / IPv6 与多分隔符', () => {
  assert.deepEqual(parseCidrs('1.2.3.4, 10.0.0.0/8'), ['1.2.3.4', '10.0.0.0/8']);
  assert.deepEqual(parseCidrs('123.207.41.190/32\n104.234.172.5/32'), ['123.207.41.190/32', '104.234.172.5/32']);
  assert.deepEqual(parseCidrs('::1/128  2001:db8::/32'), ['::1/128', '2001:db8::/32']);
  assert.deepEqual(parseCidrs(''), []);
});

test('parseCidrs：拒绝粘连 IP、多斜杠、非法地址与前缀越界', () => {
  for (const bad of [
    '123.207.41.190/32104.234.172.5/32', // 单行 input 吃掉换行后的粘连形态
    '123.207.41.190104.234.172.5',
    '1.2.3.4/24/1',
    '999.999.999.999/32',
    '10.0.0.0/33',
    '2001:db8::/129',
    '10.0.0.0/-1',
  ]) {
    assert.throws(() => parseCidrs(bad), /不合法|无效|超出|前缀/, `应该拒绝：${bad}`);
  }
});

test('Caddy 配置：loginAllow(403) 排在 loginLimit(rate_limit) 之前', () => {
  const st = require('../src/core/state.js');
  st.loadState();
  st.stateProxy.settings.security.loginAllow = { enabled: true, paths: '/panel/login', ips: '192.168.0.0/16' };
  st.stateProxy.settings.security.loginLimit = { enabled: true, paths: '/panel/login,/api/login', perMin: 10 };
  const { buildCaddyConfig } = require('../src/core/caddy.js');
  const routes = buildCaddyConfig().apps.http.servers.main.routes;
  const idxAllow = routes.findIndex((r) => r.match && r.match[0] && r.match[0].not && r.terminal === true);
  const idxLimit = routes.findIndex((r) => (r.handle || []).some((h) => h.handler === 'rate_limit' && h.rate_limits && h.rate_limits.login));
  assert.ok(idxAllow >= 0 && idxLimit >= 0, '两条规则都要在');
  assert.ok(idxAllow < idxLimit, `loginAllow(${idxAllow}) 应排在 loginLimit(${idxLimit}) 前`);
});
