import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfp-cw-zones-'));
process.env.DATA_DIR = tmp;

// certwatch 在 load 时就解构了 cfApi / getCertExpiry —— 先往 require.cache 塞假的再 require
const ip = require.resolve('../src/core/integrations.js');
const tp = require.resolve('../src/core/tlsprobe.js');
const future = (days) => new Date(Date.now() + days * 86400000).toISOString();
let failZ2 = false;
let zonesApiDown = false;
let zonesApiNull = false;
let special = false;

require.cache[tp] = {
  id: tp, filename: tp, loaded: true,
  exports: {
    getCertExpiry: async (h) => (h === 'ok.test'
      ? { ok: true, host: h, daysLeft: 12, validTo: future(12) }
      : { ok: false, host: h, error: 'nope' }),
  },
};
require.cache[ip] = {
  id: ip, filename: ip, loaded: true,
  exports: {
    cfApi: async (p) => {
      if (p.startsWith('/zones?')) {
        if (zonesApiDown) throw new Error('boom');
        if (zonesApiNull) return null;
        return [{ id: 'z1', name: 'a.test' }, { id: 'z2', name: 'b.test' }];
      }
      if (failZ2 && p.includes('/z2/')) throw new Error('boom');
      if (p.includes('/z1/')) {
        if (special) {
          return [
            { id: 'n1', type: 'universal', hosts: ['ok.test'], status: 'active' },  // 没 expires_on → 走 TLS 实测
            { id: 'n2', hosts: null },                                               // 没 hosts → no host
            { id: 'n3', hosts: ['bad.test'] },                                        // TLS 失败
          ];
        }
        return [{ id: 'c1', type: 'universal', hosts: ['a.test', '*.a.test'], status: 'active', expires_on: future(20) }];
      }
      if (p.includes('/z2/')) return [{ id: 'c2', type: 'universal', hosts: ['b.test'], status: 'active', expires_on: future(50) }];
      return [];
    },
  },
};

const cw = require('../src/core/certwatch.js');
const state = require('../src/core/state.js').state;
if (!state.settings.cf) state.settings.cf = {};

test('zoneList: /zones 列 token 能看到的全部 zone，去重并把 cf.zoneId 补进来', async () => {
  state.settings.cf.zoneId = '';
  assert.deepEqual((await cw.zoneList()).map((z) => z.id), ['z1', 'z2']);
  state.settings.cf.zoneId = 'z1';
  assert.deepEqual((await cw.zoneList()).map((z) => z.id), ['z1', 'z2'], '已在列表里的 zoneId 不重复');
  state.settings.cf.zoneId = 'z9';
  assert.deepEqual((await cw.zoneList()).map((z) => z.id), ['z1', 'z2', 'z9']);
  state.settings.cf.zoneId = '';
});

test('zoneList: /zones 返回非数组时当空列表，还能退回 cf.zoneId', async () => {
  zonesApiNull = true;
  state.settings.cf.zoneId = 'z7';
  try { assert.deepEqual((await cw.zoneList()).map((z) => z.id), ['z7']); }
  finally { zonesApiNull = false; state.settings.cf.zoneId = ''; }
});

test('collectCerts: 多 zone 的证书汇总，每条带 zone 字段', async () => {
  const certs = await cw.collectCerts();
  assert.deepEqual(certs.map((c) => c.id).sort(), ['c1', 'c2']);
  const c1 = certs.find((c) => c.id === 'c1');
  assert.equal(c1.zone, 'a.test');
  assert.ok(c1.daysLeft >= 19, `daysLeft 应约 20，实际 ${c1.daysLeft}`);
});

test('collectCerts: 单个 zone 拉失败不影响别的 zone', async () => {
  failZ2 = true;
  try { assert.deepEqual((await cw.collectCerts()).map((c) => c.id), ['c1']); }
  finally { failZ2 = false; }
});

test('collectCerts: 没 expires_on 的走 TLS 实测；没 hosts 的给 no host；TLS 失败也照实记', async () => {
  special = true;
  try {
    const certs = await cw.collectCerts();
    const by = Object.fromEntries(certs.map((c) => [c.id, c]));
    assert.equal(by.n1.daysLeft, 12);
    assert.equal(by.n1.type, 'universal');
    assert.equal(by.n2.type, 'universal');
    assert.equal(by.n2.status, 'unknown');
    assert.equal(by.n2.tls.error, 'no host');
    assert.equal(by.n3.tls.ok, false);
    assert.equal(by.n3.daysLeft, null);
  } finally { special = false; }
});

test('collectCerts: 连 zoneId 都没有时报错；/zones 挂了还能退回 zoneId', async () => {
  zonesApiDown = true;
  state.settings.cf.zoneId = '';
  await assert.rejects(() => cw.collectCerts(), /Zone ID/);
  state.settings.cf.zoneId = 'z1';
  assert.deepEqual((await cw.collectCerts()).map((c) => c.id), ['c1']);
  zonesApiDown = false;
  state.settings.cf.zoneId = '';
});
