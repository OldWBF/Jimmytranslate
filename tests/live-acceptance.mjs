import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const evidence = fileURLToPath(new URL('../output/playwright/iteration-2/', import.meta.url));
const key = 'fixture-' + randomUUID();
const endpoint = 'https://api.deepseek.com/chat/completions';
const fixture = await readFile(new URL('./fixtures/index.html', import.meta.url), 'utf8');
const sections = 'article :is(h1,h2,p,li)';
const many = '<!doctype html><html lang="en"><title>Queue sample</title><article>' +
  Array.from({length: 20}, (_, i) => '<p>Reading paragraph number ' + (i + 1) + '.</p>').join('') + '</article></html>';
const interfacePage = `<!doctype html><html lang="en"><title>Interface sample</title>
  <nav><a href="#article">Documentation</a></nav>
  <main><article id="article"><p>Read the article.</p></article>
    <button id="filters">Filters</button><button id="settings">Settings</button>
    <output id="clicks">0</output></main>
  <footer><span>Privacy policy</span></footer>
  <script>
    const counter = document.querySelector('#clicks');
    document.querySelector('#filters').addEventListener('click', () => counter.value = Number(counter.value) + 1);
  </script></html>`;
const fixtures = new Map([['/', fixture], ['/many', many], ['/interface', interfacePage]]);
const server = createServer((request, response) => {
  const page = fixtures.get(new URL(request.url, 'http://localhost').pathname);
  if (!page) return response.writeHead(404).end();
  response.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}).end(page);
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const requests = [];
const expectedBySource = new Map();
const checks = [];
const wireErrors = [];
const consoleErrors = [];
const pending = [];
let scenario = 'success';
let context;

async function waitFor(check, description, ms = 10000) {
  const deadline = Date.now() + ms;
  do {
    if (wireErrors.length) throw new Error(wireErrors[0]);
    if (await check()) return;
    await delay(30);
  } while (Date.now() < deadline);
  throw new Error(description);
}

async function setupInterception(route) {
  const request = route.request();
  if (new URL(request.url()).origin === origin) return route.continue();
  try {
    assert.ok(request.url() === endpoint && request.method() === 'POST', '请求目的地或方法不符合契约');
    const headers = await request.allHeaders();
    assert.ok(headers.authorization === 'Bearer ' + key, 'Bearer 鉴权不匹配');
    assert.match(headers['content-type'] || '', /application\/json/);
    const body = request.postDataJSON();
    assert.equal(body.model, 'deepseek-flash');
    assert.equal(body.stream, false);
    assert.deepEqual(body.thinking, {type:'disabled'});
    assert.deepEqual(body.response_format, {type:'json_object'});
    const prompt = body.messages.find(message => message.role === 'system')?.content;
    assert.ok(typeof prompt === 'string' && /JSON/i.test(prompt));
    const input = JSON.parse(body.messages.find(message => message.role === 'user').content);
    const segments = input.segments;
    assert.ok(Array.isArray(segments) && segments.length > 0);
    assert.equal(new Set(segments.map(segment => segment.id)).size, segments.length);
    assert.ok(segments.every(segment => typeof segment.id === 'string' && typeof segment.text === 'string'));
    assert.ok(!JSON.stringify(body).includes(key), '请求正文含凭据');
    assert.ok(!JSON.stringify(input).includes('私有备注') && !JSON.stringify(input).includes(origin), '输入包含表单或来源地址');
    const ids = segments.map(segment => segment.id);
    const entry = {scenario, ids};
    requests.push(entry);
    let status = 200;
    let data;
    let parts = segments.map(segment => {
      const text = '译文' + segment.id;
      expectedBySource.set(segment.text, text);
      return {id:segment.id, text};
    });
    if (scenario === 'partial') {
      // The first two segments belong to distinct single-segment paragraphs in this fixture.
      parts = parts.slice(1);
      parts.push(parts[0]);
    }
    const modes = {unauthorized:401, balance:402, limited:429};
    if (Object.hasOwn(modes, scenario)) {
      status = modes[scenario];
      data = {error:{message:'Local fixture'}};
    } else {
      const finish = scenario === 'truncated' ? 'length' : 'stop';
      data = {choices:[{finish_reason:finish, message:{content:JSON.stringify({segments:parts.reverse()})}}]};
    }
    if (scenario === 'hold' || scenario === 'timeout') {
      await new Promise(resolve => pending.push(resolve));
    }
    await route.fulfill({status, contentType:'application/json', body:JSON.stringify(data)});
  } catch (error) {
    // A canceled held route may have already been closed by Chrome.
    if (!(error.message.includes('closed') && ['hold','timeout'].includes(scenario))) wireErrors.push(error.message);
    await route.abort().catch(() => {});
  }
}

async function contentWorld(page, extOrigin) {
  const session = await context.newCDPSession(page);
  const worlds = [];
  session.on('Runtime.executionContextCreated', ({context}) => worlds.push(context));
  await session.send('Runtime.enable');
  for (const world of worlds.filter(world => !world.auxData?.isDefault)) {
    const reply = await session.send('Runtime.evaluate', {contextId:world.id,expression:'globalThis.chrome?.runtime?.getURL?.("")'});
    if (reply.result.value === extOrigin) {
      return async expression => {
        const result = await session.send('Runtime.evaluate', {contextId:world.id,expression,awaitPromise:true,returnByValue:true});
        assert.ok(!result.exceptionDetails, '内容脚本验证失败');
        return result.result.value;
      };
    }
  }
  throw new Error('未找到实际扩展内容脚本');
}

try {
  context = await chromium.launchPersistentContext('', {
    channel:'chromium', headless:true, executablePath:process.env.JIMMY_CHROMIUM_PATH || undefined,
    args:['--disable-extensions-except=' + extension, '--load-extension=' + extension, '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    viewport:{width:1160,height:900}, locale:'zh-CN',
  });
  // Real browser requests (including MV3 worker requests) terminate at this handler.
  // Non-loopback DNS is disabled in this fresh profile as an independent backstop.
  await context.route(/^https?:\/\//, setupInterception);
  context.on('console', message => {
    if (message.text().includes(key)) consoleErrors.push('控制台日志出现凭据');
  });
  context.on('page', page => page.on('pageerror', () => consoleErrors.push('页面脚本错误')));
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extOrigin = new URL('/', worker.url()).href;
  assert.deepEqual(await worker.evaluate(() => chrome.runtime.getManifest().host_permissions), ['https://api.deepseek.com/*']);
  const page = await context.newPage();
  const start = () => page.getByRole('button',{name:'翻译此页'});
  const retry = () => page.getByRole('button',{name:'重试未完成'});
  const status = () => page.getByRole('status').innerText();
  async function load(path = '/') {
    await page.goto(origin + path);
    await start().waitFor();
  }
  await load();
  const inspect = await contentWorld(page, extOrigin);
  const getSettings = () => inspect('chrome.runtime.sendMessage({type:"getSettings"})');
  const defaults = await getSettings();
  assert.equal(defaults.provider, 'deepseek');
  assert.equal(defaults.hasKey, false);
  await worker.evaluate(() => chrome.storage.local.set({enabled:true}));
  assert.equal((await getSettings()).provider, 'demo', '上一轮已启用的本地演示应自动识别');
  await worker.evaluate(() => chrome.storage.local.remove('enabled'));
  await start().click();
  await waitFor(async () => /Key|密钥/.test(await status()), '缺 Key 时未提示配置个人凭据');
  const openOptions = context.waitForEvent('page', {predicate:view => view.url().startsWith(extOrigin)});
  await page.getByRole('button',{name:'去设置'}).click();
  const options = await openOptions;
  const demo = options.getByRole('checkbox',{name:'启用本地演示'});
  await demo.check();
  assert.equal(await demo.isChecked(),true);
  await waitFor(async () => (await getSettings()).provider === 'demo','演示切换未保存');
  await options.locator('#api-key').fill(key);
  await options.getByRole('button',{name:'保存并使用 DeepSeek'}).click();
  await waitFor(async () => {
    const config = await getSettings();
    return config.provider === 'deepseek' && config.hasKey && !JSON.stringify(config).includes(key);
  }, '保存凭据后未切换至官方模式或返回了密钥');
  assert.equal(await options.locator('#api-key').inputValue(), '');
  assert.equal(await demo.isChecked(), false);
  assert.equal(await page.evaluate(() => !!globalThis.chrome?.storage?.local), false);
  assert.equal(await inspect('(async()=>{try{return !!(await chrome.storage.local.get(null))}catch{return false}})()'), false, '内容脚本仍可读取 local 存储');
  assert.equal(requests.length, 0);
  checks.push('首次配置、旧演示迁移、保存后切到官方服务、内容脚本存储隔离');
  await mkdir(evidence,{recursive:true});
  await options.screenshot({path:join(evidence,'settings.png')});
  await page.bringToFront();
  await page.locator('#reading-note').fill('私有备注');
  const original = await page.locator('article').innerHTML();
  const sourceFragments = await page.locator(sections).evaluateAll(blocks => blocks.map(block => {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode.data);
    return texts;
  }));
  await start().click();
  await waitFor(async () => (await page.locator(sections).allInnerTexts()).every(text => text.includes('译文')), '翻译未完成');
  const rendered = await page.locator(sections).allInnerTexts();
  for (const [i,texts] of sourceFragments.entries()) {
    const expected = texts.map(text => expectedBySource.get(text) ?? expectedBySource.get(text.trim()));
    assert.ok(expected.every(Boolean), '缺少请求中的输入片段');
    assert.ok(rendered[i].includes(expected.join('')), '倒序返回的译文没有按段落 ID 对齐');
  }
  assert.equal(requests.length,1);
  await page.getByRole('button',{name:'显示原文'}).click();
  assert.equal(await page.locator('article').innerHTML(),original);
  checks.push('当前官方模型、鉴权、结构化 ID、乱序结果、还原');
  await load('/interface');
  const scopeToggle = options.getByRole('checkbox', {name:'同时翻译导航、页脚和按钮', exact:true});
  assert.equal(await scopeToggle.isChecked(), false);
  const interfaceLabels = ['Documentation', 'Filters', 'Settings', 'Privacy policy'];
  const controls = page.locator('nav a, #filters, #settings, footer > span');
  const originalControls = await controls.allInnerTexts();
  assert.deepEqual(originalControls, interfaceLabels);
  const button = page.locator('#filters');
  const buttonNode = await button.elementHandle();
  expectedBySource.clear();
  scenario = 'body-only';
  await start().click();
  await waitFor(async () => (await page.locator('article p').innerText()).includes('译文'), '关闭界面翻译时正文未译');
  assert.deepEqual([...expectedBySource.keys()], ['Read the article.']);
  assert.deepEqual(await controls.allInnerTexts(), originalControls);

  async function switchInterface(enabled) {
    const before = requests.length;
    await options.bringToFront();
    await scopeToggle.setChecked(enabled);
    await waitFor(() => options.evaluate(async expected => {
      const current = await chrome.runtime.sendMessage({type:'getSettings'});
      return current.includeInterface === expected && current.provider === 'deepseek' && current.hasKey;
    },enabled), '切换范围后官方设置异常');
    const keyRetained = await worker.evaluate(async expected => (await chrome.storage.local.get('apiKey')).apiKey === expected, key);
    assert.ok(keyRetained, '切换范围更改了凭据');
    await page.bringToFront();
    await start().waitFor();
    assert.equal(requests.length, before, '切换范围触发了翻译请求');
  }

  await switchInterface(true);
  expectedBySource.clear();
  scenario = 'body-and-interface';
  await start().click();
  await waitFor(async () => (await controls.allInnerTexts()).every(text => text.includes('译文')), '导航、页脚或按钮未译');
  assert.deepEqual([...expectedBySource.keys()].sort(), ['Read the article.', ...interfaceLabels].sort());
  await button.click();
  assert.equal(await page.locator('#clicks').innerText(), '1');
  await page.getByRole('button',{name:'显示原文'}).click();
  assert.deepEqual(await controls.allInnerTexts(), originalControls);
  assert.equal(await buttonNode.evaluate(node => node === document.querySelector('#filters')), true);
  await button.click();
  assert.equal(await page.locator('#clicks').innerText(), '2');
  await switchInterface(false);
  checks.push('界面开关默认关闭；主动翻译才发送选定范围；导航、页脚和按钮可翻译、点击、还原');
  await load();
  scenario = 'partial';
  await start().click();
  await retry().waitFor();
  const partial = requests.at(-1);
  const partialText = await page.locator(sections).allInnerTexts();
  assert.ok(partialText.slice(0,2).every(text => !text.includes('译文')));
  assert.ok(partialText.slice(2).every(text => text.includes('译文')));
  scenario = 'retry';
  await retry().click();
  await waitFor(async () => (await page.locator(sections).allInnerTexts()).every(text => text.includes('译文')), '部分结果重试未完成');
  assert.deepEqual(requests.at(-1).ids, partial.ids.slice(0,2));
  checks.push('缺项与重复 ID 均保留原文，只重试失败范围');
  for (const [mode, pattern] of [['unauthorized',/Key|凭据|密钥/], ['balance',/余额/], ['limited',/请求受限|限流|频繁|太快/], ['truncated',/格式|不完整|截断|解析/]]) {
    scenario=mode;
    await load();
    const before = requests.length;
    await start().click();
    await waitFor(async () => pattern.test(await status()), '等待错误提示 ' + mode);
    assert.equal(requests.length,before + 1);
    assert.ok((await page.locator(sections).allInnerTexts()).every(text => !text.includes('译文')));
    checks.push(mode);
  }
  scenario = 'hold';
  await load('/many');
  const cancelStart = requests.length;
  await start().click();
  await waitFor(() => pending.length === 1,'撤回用例未发出首批');
  await page.getByRole('button',{name:'显示原文'}).click();
  pending.shift()();
  await delay(450);
  assert.equal(requests.length,cancelStart+1);
  assert.ok(!(await page.locator('article').innerText()).includes('译文'));
  await start().click();
  await waitFor(() => pending.length === 1,'换页用例未发出首批');
  await load();
  pending.shift()();
  await delay(400);
  assert.equal(requests.length,cancelStart+2);
  assert.ok(!(await page.locator('article').innerText()).includes('译文'));
  checks.push('在途还原和整页导航均作废旧任务，未继续排队');
  scenario = 'timeout';
  await start().click();
  await waitFor(() => pending.length === 1,'超时用例未发送');
  await waitFor(async () => /超时/.test(await status()), '25 秒超时提示未出现', 30000);
  pending.shift()();
  checks.push('真实后台计时器超时后保留原文');
  await options.bringToFront();
  await options.getByRole('button',{name:'清除 Key'}).click();
  await waitFor(async () => !(await options.getByRole('button',{name:'清除 Key'}).isVisible()), '设置未清除');
  await page.bringToFront();
  await load();
  const afterClear = requests.length;
  await start().click();
  await page.getByRole('button',{name:'去设置'}).waitFor();
  assert.equal(requests.length,afterClear);
  // Query for equality inside the worker. Never return raw stored values to the report.
  assert.equal(await worker.evaluate(async sentinel => Object.values(await chrome.storage.local.get(null)).includes(sentinel),key),false);
  assert.deepEqual(wireErrors,[]);
  assert.deepEqual(consoleErrors,[]);
  checks.push('清除后无凭据和翻译请求');
  const cdp = await context.newCDPSession(page);
  const browser = (await cdp.send('Browser.getVersion')).product;
  const version = await worker.evaluate(() => chrome.runtime.getManifest().version);
  await writeFile(join(evidence,'live-acceptance.json'),JSON.stringify({
    version,browser,runAt:new Date().toISOString(),transport:'Chrome MV3 worker HTTPS POST intercepted locally by Playwright; non-loopback DNS disabled',
    model:'deepseek-flash',checks,requests:requests.map(({scenario,ids}) => ({scenario,segments:ids.length})),externalNetworkCalls:0,
  },null,2) + '\n');
  console.log('PASS DeepSeek 浏览器验收 · ' + checks.length + ' 项，官方模式请求均由本机拦截');
} finally {
  for (const release of pending) release();
  await context?.close();
  await new Promise(resolve => server.close(resolve));
}
