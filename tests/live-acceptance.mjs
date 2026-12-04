import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const evidence = fileURLToPath(new URL('../output/playwright/v2.2/', import.meta.url));
const modelFixtures = {
  deepseek: {base:'https://api.deepseek.com', model:'deepseek-flash'},
  openai: {base:'https://api.openai.com/v1', model:'gpt-5.4-mini'},
  glm: {base:'https://open.bigmodel.cn/api/paas/v4', model:'glm-5.3-flash'},
  relay: {base:'https://relay.example.test/compat/v1', model:'private-translation-model'},
};
for (const fixture of Object.values(modelFixtures)) {
  fixture.key = 'fixture-' + randomUUID();
  fixture.endpoint = fixture.base + '/chat/completions';
}
const migrationKey = 'fixture-' + randomUUID();
const fixtureKeys = [migrationKey, ...Object.values(modelFixtures).map(fixture => fixture.key)];
const key = modelFixtures.deepseek.key;
let expectedRoute = 'deepseek';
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
const expertsPage = '<!doctype html><html lang="en"><title>Expert sample</title><article><p>Zero trust architecture requires least privilege.</p></article></html>';
const fixtures = new Map([['/', fixture], ['/many', many], ['/interface', interfacePage], ['/experts', expertsPage]]);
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
let expectedExpertTerms;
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
    const fixture = modelFixtures[expectedRoute];
    assert.ok(request.url() === fixture.endpoint && request.method() === 'POST', '请求目的地或方法不符合契约');
    const headers = await request.allHeaders();
    assert.ok(headers.authorization === 'Bearer ' + fixture.key, '请求使用了错误的服务商 Key');
    assert.match(headers['content-type'] || '', /application\/json/);
    const body = request.postDataJSON();
    assert.equal(body.model, fixture.model);
    assert.equal(body.stream, false);
    if (expectedRoute === 'deepseek') {
      assert.deepEqual(body.thinking, {type:'disabled'});
      assert.deepEqual(body.response_format, {type:'json_object'});
    }
    const prompt = body.messages.find(message => message.role === 'system')?.content;
    assert.ok(typeof prompt === 'string' && /JSON/i.test(prompt));
    const input = JSON.parse(body.messages.find(message => message.role === 'user').content);
    const segments = input.segments;
    assert.ok(Array.isArray(segments) && segments.length > 0);
    assert.equal(new Set(segments.map(segment => segment.id)).size, segments.length);
    assert.ok(segments.every(segment => typeof segment.id === 'string' && typeof segment.text === 'string'));
    const serialized = JSON.stringify(body);
    assert.ok(fixtureKeys.every(candidate => !serialized.includes(candidate)), '请求正文含凭据');
    assert.ok(!JSON.stringify(input).includes('私有备注') && !JSON.stringify(input).includes(origin), '输入包含表单或来源地址');
    if (scenario === 'test-connection') {
      assert.deepEqual(segments.map(segment => segment.text), ['The connection is working.']);
      assert.equal(input.context, undefined, '连接测试发送了网页上下文');
    }
    const ids = segments.map(segment => segment.id);
    const entry = {scenario, ids, destination:new URL(request.url()).hostname, model:body.model};
    requests.push(entry);
    let status = 200;
    let data;
    let parts = segments.map(segment => {
      const text = '译文' + segment.id;
      expectedBySource.set(segment.text, text);
      return {id:segment.id, text};
    });
    if (scenario === 'expert') {
      assert.equal(input.context?.title, 'Expert sample', '行业专家请求遗漏网页标题');
      assert.match(prompt, /CVE|身份验证/, '安全专家提示缺少行业规则');
      const expected = expectedExpertTerms;
      assert.deepEqual(Object.values(input.terminology).map(term => term.target), expected);
      const markers = Object.keys(input.terminology);
      parts = [{id:segments[0].id,text:markers.join('要求') + '。'}];
    }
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

const production = JSON.parse(await readFile(join(extension,'manifest.json'),'utf8'));
const pregranted = Object.values(modelFixtures).filter(item => item !== modelFixtures.deepseek)
  .map(({base}) => new URL(base).origin + '/*');
assert.ok(production.optional_host_permissions.includes('https://*/*'));
assert.ok(pregranted.every(pattern => !production.host_permissions.includes(pattern)));
const temporary = await mkdtemp(join(tmpdir(), 'jimmy-v22-browser-'));
const browserExtension = join(temporary,'extension');
try {
  // Headless Chrome cannot click its native extension permission dialog. Grant
  // only the three test origins in the temporary package before driving the UI.
  await cp(extension,browserExtension,{recursive:true});
  await writeFile(join(browserExtension,'manifest.json'),JSON.stringify({
    ...production, host_permissions:[...production.host_permissions,...pregranted],
  }));
  context = await chromium.launchPersistentContext('', {
    channel:'chromium', headless:true, executablePath:process.env.JIMMY_CHROMIUM_PATH || undefined,
    args:['--disable-extensions-except=' + browserExtension, '--load-extension=' + browserExtension, '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    viewport:{width:1160,height:900}, locale:'zh-CN',
  });
  // Real browser requests (including MV3 worker requests) terminate at this handler.
  // Non-loopback DNS is disabled in this fresh profile as an independent backstop.
  await context.route(/^https?:\/\//, setupInterception);
  context.on('console', message => {
    if (fixtureKeys.some(candidate => message.text().includes(candidate))) consoleErrors.push('控制台日志出现凭据');
  });
  context.on('page', page => page.on('pageerror', () => consoleErrors.push('页面脚本错误')));
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extOrigin = new URL('/', worker.url()).href;
  const send = (target, message) => target.evaluate(message => chrome.runtime.sendMessage(message),message);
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
  const profileSelection = options.locator('#model-profile');
  const saveModel = options.getByRole('button',{name:'保存并使用模型',exact:true});
  const deleteModel = options.getByRole('button',{name:'删除配置',exact:true});
  const listModels = () => send(options,{type:'getModels'});
  async function fillModel({provider, base, model, key, name}) {
    await options.locator('#model-name').fill(name);
    await options.locator('#model-provider').selectOption(provider);
    await options.locator('#model-base-url').fill(base);
    await options.locator('#model-id').fill(model);
    await options.locator('#api-key').fill(key);
  }
  async function waitForModel(name) {
    await waitFor(async () => {
      const current = await listModels();
      return current.profiles.some(profile => profile.name === name && profile.id === current.activeId);
    },'模型配置未激活');
    const current = await listModels();
    return current.activeId;
  }
  await worker.evaluate(async legacy => chrome.storage.local.set({apiKey:legacy}), migrationKey);
  const legacy = await listModels();
  assert.ok(legacy.profiles.some(profile => profile.id === 'legacy' && profile.provider === 'deepseek' && profile.hasKey));
  assert.ok(fixtureKeys.every(candidate => !JSON.stringify(legacy).includes(candidate)));
  await options.reload();
  await profileSelection.selectOption('legacy');
  await fillModel({...modelFixtures.deepseek, provider:'deepseek', name:'DeepSeek 浏览器验收'});
  await saveModel.click();
  await waitFor(async () => {
    const config = await getSettings();
    return config.provider === 'deepseek' && config.hasKey && !JSON.stringify(config).includes(key);
  }, '保存凭据后未切换至官方模式或返回了密钥');
  await waitFor(async () => await options.locator('#api-key').inputValue() === '', '保存后设置页仍显示输入的 Key');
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
    const current = await listModels();
    assert.ok(current.profiles.some(profile => profile.id === current.activeId && profile.hasKey), '切换范围更改了凭据');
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
  await load('/experts');
  const popupUrl = extOrigin + 'popup.html';
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  const expert = popup.getByRole('combobox',{name:'翻译专家'});
  await expert.selectOption('security');
  await popup.getByText('已切换。回到网页点「译」应用。').waitFor();
  await page.bringToFront();
  scenario = 'expert';
  expectedExpertTerms = ['零信任架构','最小权限'];
  await start().click();
  await page.getByText('零信任架构要求最小权限。',{exact:true}).waitFor();
  await options.bringToFront();
  const expertsForm = options.locator('#expert-form');
  await expertsForm.getByLabel('名称',{exact:true}).fill('编辑部术语');
  await expertsForm.getByLabel('基础词库').selectOption('security');
  await expertsForm.getByLabel('自定义术语').fill('least privilege = 最小特权');
  await expertsForm.getByRole('button',{name:'保存并使用专家'}).click();
  await options.getByText('已保存并选用专家。回到网页点「译」应用。',{exact:true}).waitFor();
  await page.bringToFront();
  await start().waitFor();
  assert.equal(await page.locator('[data-jimmytranslate-translation]').count(),0);
  expectedExpertTerms = ['零信任架构','最小特权'];
  const beforeExpertClick = requests.length;
  await start().click();
  await page.getByText('零信任架构要求最小特权。',{exact:true}).waitFor();
  assert.equal(requests.length,beforeExpertClick+1);
  await page.screenshot({path:join(evidence,'expert.png')});
  await options.bringToFront();
  options.once('dialog', dialog => dialog.accept());
  await expertsForm.getByRole('button',{name:'删除专家'}).click();
  await options.getByText('已删除专家。',{exact:true}).waitFor();
  await popup.reload();
  await waitFor(async () => await expert.inputValue() === 'general', '删除启用的专家后应退回通用');
  await popup.close();
  checks.push('工具栏切换专家、自定义译法优先、旧译文清除、删除回到通用');

  await options.bringToFront();
  const savedModels = await listModels();
  const deepseekId = savedModels.activeId;
  assert.ok(deepseekId);
  const providerIds = [deepseekId];
  for (const route of ['openai','glm','relay']) {
    await options.bringToFront();
    await profileSelection.selectOption('');
    const service = modelFixtures[route];
    const provider = route === 'relay' ? 'openai' : route;
    const name = '验收 ' + route;
    await fillModel({...service, provider, name});
    scenario = 'test-connection';
    expectedRoute = route;
    const beforeTest = requests.length;
    await options.getByRole('button',{name:'测试连接',exact:true}).click();
    await waitFor(() => requests.length === beforeTest + 1,'测试连接未发出固定短文请求');
    await saveModel.click();
    providerIds.push(await waitForModel(name));
    await page.bringToFront();
    await load('/experts');
    scenario = 'provider-page';
    await start().click();
    await waitFor(async () => (await page.locator('article p').innerText()).includes('译文'), '切换模型后网页未译');
    assert.equal(requests.at(-1).destination, new URL(service.base).hostname);
    assert.equal(requests.at(-1).model, service.model);
  }
  assert.ok(fixtureKeys.every(candidate => !JSON.stringify(consoleErrors).includes(candidate)));
  checks.push('OpenAI、DeepSeek、智谱和兼容地址从设置保存，测试连接和网页调用使用各自模型与凭据');

  const modelPopup = await context.newPage();
  await modelPopup.goto(popupUrl);
  const modelChoice = modelPopup.getByRole('combobox',{name:'翻译模型',exact:true});
  await waitFor(async () => await modelChoice.inputValue() === providerIds.at(-1),'工具栏未显示当前模型');
  const beforeModelSwitch = requests.length;
  await modelChoice.selectOption(deepseekId);
  await waitFor(async () => (await listModels()).activeId === deepseekId,'工具栏切换模型未生效');
  await modelPopup.close();
  await page.bringToFront();
  await start().waitFor();
  assert.equal(await page.locator('[data-jimmytranslate-translation]').count(),0);
  assert.equal(requests.length,beforeModelSwitch,'切换模型触发了翻译请求');
  expectedRoute = 'deepseek';
  await start().click();
  await waitFor(async () => (await page.locator('article p').innerText()).includes('译文'), '工具栏切回 DeepSeek 后未译');
  assert.equal(requests.at(-1).model,modelFixtures.deepseek.model);
  checks.push('工具栏切换已保存模型，清除旧译文并等待重新点击');

  await options.bringToFront();
  for (const id of providerIds) {
    await profileSelection.selectOption(id);
    options.once('dialog', dialog => dialog.accept());
    await deleteModel.click();
    await waitFor(async () => !(await listModels()).profiles.some(profile => profile.id === id),'删除配置未生效');
  }
  await page.bringToFront();
  await load();
  const afterClear = requests.length;
  await start().click();
  await page.getByRole('button',{name:'去设置'}).waitFor();
  assert.equal(requests.length,afterClear);
  // Query for equality inside the worker. Never return raw stored values to the report.
  assert.equal(await worker.evaluate(async sentinels => {
    const encoded = JSON.stringify(await chrome.storage.local.get(null));
    return sentinels.some(value => encoded.includes(value));
  },fixtureKeys),false);
  assert.deepEqual(wireErrors,[]);
  assert.deepEqual(consoleErrors,[]);
  checks.push('清除后无凭据和翻译请求');
  const cdp = await context.newCDPSession(page);
  const browser = (await cdp.send('Browser.getVersion')).product;
  const version = await worker.evaluate(() => chrome.runtime.getManifest().version);
  await writeFile(join(evidence,'live-acceptance.json'),JSON.stringify({
    version,browser,runAt:new Date().toISOString(),transport:'Chrome MV3 worker HTTPS POST intercepted locally by Playwright; non-loopback DNS disabled',
    checks,requests:requests.map(({scenario,ids,destination,model}) => ({scenario,destination,model,segments:ids.length})),externalNetworkCalls:0,
    permissionSetup:'The temporary test package pregranted the exact non-DeepSeek origins to run headlessly.',
  },null,2) + '\n');
  console.log('PASS 多模型浏览器验收 · ' + checks.length + ' 项，官方模式请求均由本机拦截');
} finally {
  for (const release of pending) release();
  await context?.close();
  await rm(temporary,{recursive:true,force:true});
  await new Promise(resolve => server.close(resolve));
}
