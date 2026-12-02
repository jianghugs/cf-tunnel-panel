import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { hostCovers, pathCovers, shadowIssues, panelExposed } = require('../src/core/guard.js');

// 这些用例的来历：0.29.83 之前 shadowIssues 用 hostsOverlap（判「有交集」）当遮挡判据，
// 结果「host=demo.example.com path=/」被判成吃掉了后面「host='' path=/qa」的规则 ——
// 于是线上根本加不了任何路径规则（保存直接 400）。改成 hostCovers（判「包含」）后才对。

test('hostCovers：空 host 表示匹配所有域名', () => {
  assert.equal(hostCovers({ host: '' }, { host: '' }), true, "两条都匹配所有域名，前一条能吃掉后一条");
  assert.equal(hostCovers({ host: '' }, { host: 'demo.example.com' }), true, '前一条匹配所有域名');
  assert.equal(hostCovers({ host: 'demo.example.com' }, { host: '' }), false, '后一条匹配所有域名，前一条只覆盖一部分 → 吃不全');
});

test('hostCovers：多域名列表按「包含」判，不是「有交集」', () => {
  assert.equal(hostCovers({ host: 'a.com,b.com' }, { host: 'b.com' }), true);
  assert.equal(hostCovers({ host: 'a.com' }, { host: 'a.com,b.com' }), false);
  assert.equal(hostCovers({ host: 'A.CoM' }, { host: 'a.com' }), true, '大小写不敏感');
  assert.equal(hostCovers({ host: 'a.com' }, { host: 'b.com' }), false);
});

test('pathCovers：/ 吃掉一切，前缀只在目录边界上算覆盖', () => {
  assert.equal(pathCovers({ path: '/' }, { path: '/qa' }), true);
  assert.equal(pathCovers({ path: '/' }, { path: '/' }), true);
  assert.equal(pathCovers({ path: '/qa' }, { path: '/' }), false);
  assert.equal(pathCovers({ path: '/qa' }, { path: '/qa' }), true);
  assert.equal(pathCovers({ path: '/qa' }, { path: '/qa/x' }), true);
  assert.equal(pathCovers({ path: '/qa' }, { path: '/qax' }), false, '/qax 不是 /qa 的子路径');
  assert.equal(pathCovers({ path: '/s/*' }, { path: '/s/abc' }), true, '通配前缀');
});

test('shadowIssues：跨域名的 / 规则不算遮挡（0.29.83 那次误报）', () => {
  const routes = [
    { id: 'demo', host: 'demo.example.com', path: '/', name: 'Demo 站点' },
    { id: 'qa', host: '', path: '/qa', name: '临时探针' },
  ];
  assert.deepEqual(shadowIssues(routes), [], '绑了域名的 / 收不到 qa 域名的流量，不是遮挡');
});

test('shadowIssues：真正吃掉的要报出来', () => {
  const catchAll = shadowIssues([
    { id: 'all', host: '', path: '/', name: '兜底' },
    { id: 'db', host: '', path: '/db', name: '数据库' },
  ]);
  assert.equal(catchAll.length, 1);
  assert.equal(catchAll[0].id, 'db');
  assert.equal(catchAll[0].byId, 'all');
  assert.match(catchAll[0].reason, /被前面的/);

  const samePath = shadowIssues([
    { id: 'x', host: 'a.com', path: '/y' },
    { id: 'y', host: 'a.com', path: '/y' },
  ]);
  assert.equal(samePath.length, 1, '同域名同路径重复，第一条永远胜出');

  const disabled = shadowIssues([
    { id: 'all', host: '', path: '/', enabled: false },
    { id: 'db', host: '', path: '/db' },
  ]);
  assert.deepEqual(disabled, [], '停用的规则不参与遮挡判定');
});

test('panelExposed：按上游端口判断面板是否还能进', () => {
  assert.equal(panelExposed([], 8090), false);
  assert.equal(panelExposed([{ upstream: 'http://127.0.0.1:8090' }], 8090), true);
  assert.equal(panelExposed([{ upstream: 'http://127.0.0.1:8090', enabled: false }], 8090), false);
  assert.equal(panelExposed([{ upstream: 'http://127.0.0.1:8091' }], 8090), false);
});
