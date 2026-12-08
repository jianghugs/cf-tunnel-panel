/* global window, document, Event, ErrorEvent */
/**
 * 真交互冒烟（v0.29.148）
 *
 * 为什么要有：已有的 dom.test.cjs 验的是「渲染出来的 DOM 对不对」，
 * 没有一条验证「点按钮 → 真发请求 → 服务端真的变了」。这个文件补上那一层。
 *
 * 只在**临时实例**上跑（会改规则、建分享）。默认拒绝打 8090/8095：
 * 那两个是生产槽位，误跑一次就会改线上配置。
 *
 *   PANEL_URL=http://127.0.0.1:8194 PANEL_USER=admin PANEL_PASS=*** \
 *     node test/e2e-ui.cjs
 */
const puppeteer = require('puppeteer');

const B = process.env.PANEL_URL || 'http://127.0.0.1:8190';
const USER = process.env.PANEL_USER || 'admin';
const PASS = process.env.PANEL_PASS || '';
const FORCE = process.env.E2E_UI_FORCE === '1';
const CADDY_ADMIN = process.env.CADDY_ADMIN || '127.0.0.1:2019';

if (/:(8090|8095)\b/.test(B) && !FORCE) {
  console.error(`拒绝在生产槽位 ${B} 上跑交互冒烟（会改规则）。确认要跑请加 E2E_UI_FORCE=1`);
  process.exit(2);
}
if (!PASS) { console.error('需要 PANEL_PASS'); process.exit(2); }

(async () => {
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS  ${name}${detail ? `  [${detail}]` : ''}`); }
  else { fail += 1; console.log(`FAIL  ${name}${detail ? `  [${detail}]` : ''}`); }
};

const browser = await puppeteer.launch({
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
});
const page = await browser.newPage();
page.on('dialog', (d) => d.accept().catch(() => {}));
page.on('pageerror', () => { /* 故意的注入异常不算失败 */ });

try {
  // ---------- 1. 登录（真填表真提交）----------
  await page.goto(`${B}/login`, { waitUntil: 'domcontentloaded' });
  await page.type('#u', USER);
  await page.type('#p', PASS);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
    page.click('button.login-submit'),
  ]);
  await new Promise((r) => setTimeout(r, 1200));
  const afterLogin = page.url();
  ok('登录：表单提交后离开登录页', !/\/login/.test(afterLogin), afterLogin.replace(B, ''));

  // ---------- 2. 改规则名 → 点保存 → 回读 → 还原 ----------
  await page.goto(`${B}/rules`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#ruleList .rule input[data-k="name"]', { timeout: 15000 });
  const first = await page.$('#ruleList .rule input[data-k="name"]');
  const origName = await page.evaluate((el) => el.value, first);
  const idx = await page.evaluate((el) => el.closest('.rule').getAttribute('data-i'), first);
  const stamp = `e2e-ui-${Date.now().toString(36)}`;
  await page.evaluate((el, v) => {
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, first, stamp);
  await page.click('#btnSave');
  await new Promise((r) => setTimeout(r, 1500));
  const saved = await page.evaluate(async () => (await (await fetch('/api/state')).json()).state.routes);
  const hit = (saved || []).find((r) => r.name === stamp);
  ok('改规则：点保存后服务端真的改了', !!hit, hit ? `第 ${idx} 条 → ${stamp}` : '回读没找到');

  // 还原
  if (hit) {
    await page.goto(`${B}/rules`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ruleList .rule input[data-k="name"]', { timeout: 15000 });
    const el2 = await page.$(`#ruleList .rule input[data-k="name"]`);
    const all = await page.evaluate(async () => (await (await fetch('/api/state')).json()).state.routes);
    const targetIdx = all.findIndex((r) => r.name === stamp);
    const el3 = await page.$(`#ruleList .rule[data-i="${targetIdx}"] input[data-k="name"]`);
    await page.evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, el3, origName);
    await page.click('#btnSave');
    await new Promise((r) => setTimeout(r, 1500));
    const back = await page.evaluate(async () => (await (await fetch('/api/state')).json()).state.routes);
    ok('改规则：还原成功', (back || []).some((r) => r.name === origName) && !(back || []).some((r) => r.name === stamp), origName);
    void el2;
  }

  // ---------- 3. 生成分享 → 打开链接 → 删除 ----------
  await page.goto(`${B}/tools`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#btnShareAdd', { timeout: 15000 });
  await page.type('#shareName', 'E2E 冒烟');
  await page.type('#shareUpstream', 'http://127.0.0.1:8091');
  await page.evaluate(() => { document.querySelector('#shareMinutes').value = '3'; });
  await page.click('#btnShareAdd');
  await new Promise((r) => setTimeout(r, 1800));
  const shares = await page.evaluate(async () => (await (await fetch('/api/shares')).json()).shares);
  const mine = (shares || []).find((s) => s.name === 'E2E 冒烟');
  ok('分享：点生成后列表里出现', !!mine, mine ? mine.url : '没出现');
  if (mine) {
    // 分享的价值在于「Caddy 上真多了一条 /s/<token> 路由」。
    // /api/match 只模拟 state.routes，分享路由不在里面，所以要直接问 Caddy 管理端。
    const token = new URL(mine.url).pathname.replace(/^\/s\//, '');
    // 下发是异步的（合并推送），这里轮询最多 10 秒，别拿单次快照判死刑。
    // 用 node:http 而不是 fetch：undici 会带 Origin，
    // Caddy 管理端看到不认识的 Origin 直接回 {"error":"client is not allowed to access from origin …"}。
    let cfgTxt = '';
    for (let i = 0; i < 20; i++) {
      cfgTxt = await new Promise((resolve) => {
        const [h, pt] = CADDY_ADMIN.split(':');
        const rq = require('node:http').request({ host: h, port: Number(pt) || 2019, path: '/config/', method: 'GET', timeout: 3000 }, (rs) => {
          let b = '';
          rs.setEncoding('utf8');
          rs.on('data', (c) => { b += c; });
          rs.on('end', () => resolve(b));
        });
        rq.on('error', (e) => resolve(`ERR ${e.message}`));
        rq.on('timeout', () => { rq.destroy(); resolve('ERR timeout'); });
        rq.end();
      });
      if (cfgTxt.includes(`/s/${token}`)) break;
      await new Promise((res) => setTimeout(res, 500));
    }
    ok('分享：Caddy 配置里真的多了这条路由', cfgTxt.includes(`/s/${token}`),
      `token=${token} len=${cfgTxt.length} head=${cfgTxt.slice(0, 50)}`);
    const delOk = await page.evaluate(async (id) => (await (await fetch(`/api/shares/${id}/delete`, { method: 'POST' })).json()).ok, mine.id);
    const after = await page.evaluate(async () => (await (await fetch('/api/shares')).json()).shares);
    ok('分享：删除后列表清空', delOk === true && !(after || []).some((s) => s.id === mine.id), `${after.length} 条剩`);
  }

  // ---------- 4. 页面异常自动上报（v0.29.148 的钩子）----------
  const marker = `e2e-ui-throw-${Date.now().toString(36)}`;
  await page.goto(`${B}/rules`, { waitUntil: 'domcontentloaded' });
  // 用合成 ErrorEvent 而不是真 throw：page.evaluate 里的 throw 跨执行上下文，
  // window.onerror 只拿得到 "Script error."，断言就测不出 message 了。
  await page.evaluate((m) => {
    window.dispatchEvent(new ErrorEvent('error', { message: m, filename: 'e2e-ui.cjs', lineno: 1 }));
  }, marker);
  await new Promise((r) => setTimeout(r, 2500));
  const seen = await page.evaluate(async () => (await (await fetch('/api/client-errors?n=50')).json()).items);
  ok('前端异常：页面抛出后服务端查得到', (seen || []).some((x) => String(x.message).includes('e2e-ui-throw')), `${(seen || []).length} 条记录`);
} catch (e) {
  fail += 1;
  console.log(`FAIL  脚本异常：${e && e.message}`);
} finally {
  await browser.close();
}

console.log(`\n${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
})();
