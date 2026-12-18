import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const evidence = fileURLToPath(new URL('../output/playwright/v0.5.0/', import.meta.url));
assert.ok(existsSync(join(extension, 'manifest.json')), 'A01: 可直接安装的目录缺少 manifest.json');
const fixture = await readFile(new URL('./fixtures/index.html', import.meta.url));
const server = createServer((request, response) => {
  if (new URL(request.url, 'http://localhost').pathname !== '/') {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(fixture);
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const english = ['Update guide', 'The update may take up to 10 minutes.', 'Before you begin',
  'Keep your device connected.', 'Do not disconnect the cable.', 'Read the release notes.'];
const chinese = ['更新指南', '更新最长可能需要 10 分钟。', '开始之前', '请保持设备连接。', '请勿拔下线缆。', '阅读发行说明。'];
const sections = 'article :is(h1,h2,p,li)';

async function until(read, matches, description) {
  const end = Date.now() + 12000;
  let latest;
  do {
    latest = await read();
    if (matches(latest)) return latest;
    await delay(50);
  } while (Date.now() < end);
  assert.fail(description + ' — ' + JSON.stringify(latest));
}

// Observe the real request and its original Promise. Product code receives exactly the
// original return value. The probe never fabricates a reply or sends a translation.
async function observeTranslation(context, page, extensionUrl) {
  const cdp = await context.newCDPSession(page);
  const worlds = [];
  cdp.on('Runtime.executionContextCreated', ({ context }) => worlds.push(context));
  await cdp.send('Runtime.enable');
  let world;
  for (const candidate of worlds.filter(world => !world.auxData?.isDefault)) {
    const result = await cdp.send('Runtime.evaluate', {
      contextId: candidate.id, expression: 'globalThis.chrome?.runtime?.getURL?.("")',
    });
    if (result.result.value === extensionUrl) { world = candidate; break; }
  }
  assert.ok(world, '未找到扩展内容脚本的独立执行环境');
  const events = [];
  cdp.on('Runtime.bindingCalled', event => {
    if (event.name === 'recordJimmyBatch' && event.executionContextId === world.id) {
      events.push(JSON.parse(event.payload));
    }
  });
  await cdp.send('Runtime.addBinding', { name: 'recordJimmyBatch', executionContextId: world.id });
  const result = await cdp.send('Runtime.evaluate', {contextId: world.id, expression: `(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (...args) => {
      const promise = original(...args);
      const message = args[0];
      if (message?.type === 'translate') {
        const ids = message.segments.map(item => item.id);
        const emit = (phase, returnedSegments) => recordJimmyBatch(JSON.stringify({
          phase, ids, returnedSegments, at: Math.round(performance.now())
        }));
        emit('sent');
        promise.then(result => emit('returned', result?.segments?.length), () => emit('rejected'));
      }
      return promise;
    };
  })()` });
  assert.equal(result.exceptionDetails, undefined);
  return events;
}

// Toolbar popups are native Chrome targets. Playwright lists normal tabs only.
async function openToolbar(context, page, worker, url) {
  const cdp = await context.newCDPSession(page);
  await worker.evaluate(() => chrome.action.openPopup());
  const target = await until(async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.url === url),
    Boolean, '找不到工具栏弹窗');
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  let sequence = 0;
  async function send(method, params = {}) {
    const id = ++sequence;
    const response = new Promise((resolve, reject) => {
      const receive = event => {
        if (event.sessionId !== sessionId) return;
        const message = JSON.parse(event.message);
        if (message.id !== id) return;
        clearTimeout(timeout);
        cdp.off('Target.receivedMessageFromTarget', receive);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      };
      const timeout = setTimeout(() => {
        cdp.off('Target.receivedMessageFromTarget', receive);
        reject(new Error('工具栏调试连接超时 ' + method));
      }, 5000);
      cdp.on('Target.receivedMessageFromTarget', receive);
    });
    await cdp.send('Target.sendMessageToTarget', {sessionId, message: JSON.stringify({id,method,params})});
    return response;
  }
  async function value(expression) {
    const reply = await send('Runtime.evaluate', {expression, returnByValue: true});
    assert.equal(reply.exceptionDetails, undefined);
    return reply.result.value;
  }
  return {
    value,
    async choose(mode) {
      return this.chooseControl('input[value="' + mode + '"]');
    },
    async chooseControl(selector) {
      const point = await value(`(() => {
        const input = document.querySelector(${JSON.stringify(selector)});
        const rect = input.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      })()`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount:1});
      }
    },
    async screenshot(path) {
      const {data} = await send('Page.captureScreenshot', {format:'png'});
      await writeFile(path, Buffer.from(data, 'base64'));
    },
    async close() {
      await cdp.send('Target.closeTarget', {targetId:target.targetId});
      await cdp.detach();
    },
  };
}

let context;
try {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    executablePath: process.env.JIMMY_CHROMIUM_PATH || undefined,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    viewport: { width: 1160, height: 900 }, locale: 'zh-CN',
  });
  context.setDefaultTimeout(10000);
  await mkdir(evidence, { recursive: true });
  const errors = [];
  const offsiteRequests = [];
  context.on('page', page => page.on('pageerror', err => errors.push(err.message)));
  context.on('request', request => {
    if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== origin) {
      offsiteRequests.push(request.url());
    }
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionUrl = new URL('/', worker.url()).href;
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.host_permissions, ['https://api.deepseek.com/*']);
  const page = await context.newPage();
  await page.goto(origin);
  const start = page.getByRole('button', { name: '翻译此页' });
  await start.waitFor();
  const batches = await observeTranslation(context, page, extensionUrl);
  const blocks = page.locator(sections);
  assert.deepEqual(await blocks.allInnerTexts(), english);
  await start.click();
  const openingSettings = context.waitForEvent('page', { predicate: view => view.url().startsWith(extensionUrl) });
  await page.getByRole('button', { name: '去设置' }).click();
  const options = await openingSettings;
  const enable = options.getByRole('checkbox', { name: '启用本地演示' });
  assert.equal(await enable.isChecked(), false);
  await enable.check();
  await until(() => worker.evaluate(async () => (await chrome.storage.local.get('enabled')).enabled),
    value => value === true, '设置未保存');
  await options.close();
  await page.bringToFront();
  const initialBall = await start.boundingBox();
  await page.mouse.move(initialBall.x + initialBall.width / 2, initialBall.y + initialBall.height / 2);
  await page.mouse.down();
  await page.mouse.move(initialBall.x - 220, initialBall.y + 140, {steps:12});
  await page.mouse.up();
  const movedBall = await start.boundingBox();
  assert.ok(movedBall.x < initialBall.x - 150 && movedBall.y > initialBall.y + 90, '拖动应改变悬浮球的位置');
  assert.deepEqual(batches, [], '拖动不能触发翻译');

  const closeBall = page.getByRole('button', {name:'关闭悬浮球'});
  await closeBall.focus();
  await closeBall.press('Enter');
  await start.waitFor({state:'hidden'});
  const reopenedPage = await context.newPage();
  await reopenedPage.goto(origin);
  await reopenedPage.getByRole('button',{name:'翻译此页'}).waitFor({state:'hidden'});
  await page.bringToFront();
  const floatingMenu = await openToolbar(context, page, worker, extensionUrl + manifest.action.default_popup);
  await until(() => floatingMenu.value('document.querySelector("#show-floating-ball")?.checked'), checked => checked === false,
    '工具栏应显示悬浮球已关闭');
  await floatingMenu.chooseControl('#show-floating-ball');
  await start.waitFor();
  const restoredBall = await start.boundingBox();
  assert.ok(Math.abs(restoredBall.x - movedBall.x) <= 1 && Math.abs(restoredBall.y - movedBall.y) <= 1,
    '重新显示应保留拖动位置');
  await floatingMenu.close();
  await reopenedPage.reload();
  await reopenedPage.getByRole('button', {name:'翻译此页'}).waitFor();
  const persistedBall = await reopenedPage.getByRole('button', {name:'翻译此页'}).boundingBox();
  assert.ok(Math.abs(persistedBall.x - restoredBall.x) <= 1 && Math.abs(persistedBall.y - restoredBall.y) <= 1,
    '重新加载页面应保留拖动位置');
  await reopenedPage.setViewportSize({width:380,height:310});
  await until(() => reopenedPage.getByRole('button', {name:'翻译此页'}).boundingBox(),
    box => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 380 && box.y + box.height <= 310,
    '缩放窗口后悬浮球应留在可见范围');
  await reopenedPage.close();
  await page.bringToFront();
  assert.deepEqual(batches, [], '关闭和恢复悬浮球不应产生翻译请求');
  console.log('PASS 浮球拖动、关闭、工具栏恢复、刷新保留位置、窗口缩小时可见');
  await start.evaluate(button => button.click());
  assert.deepEqual(batches, []);
  await page.locator('#reading-note').fill('保留我的备注');
  const articleBefore = await page.locator('article').innerHTML();
  const originalLink = await page.locator('article a').elementHandle();
  await start.focus();
  await page.keyboard.press('Enter');
  await until(() => blocks.allInnerTexts(), texts => texts.every((text, i) => text.includes(chinese[i])), '双语未完整显示');
  const bilingual = await blocks.allInnerTexts();
  bilingual.forEach((value, i) => assert.equal(value.replace(/\s/g, ''), (english[i] + chinese[i]).replace(/\s/g, '')));
  assert.equal(batches.filter(event => event.phase === 'sent').length, 3);
  await page.screenshot({path:join(evidence,'bilingual.png')});

  const popup = await openToolbar(context, page, worker, extensionUrl + manifest.action.default_popup);
  await until(() => popup.value('document.querySelector("#requests")?.textContent'), n => n === '3', '工具栏批次计数不符');
  await popup.choose('chinese');
  await until(() => blocks.allInnerTexts(), texts => texts.every((text, i) => text === chinese[i]), '仅中文未完整显示');
  assert.equal(await originalLink.evaluate(node => node === document.querySelector('article a')), true);
  assert.equal(await page.locator('#reading-note').inputValue(), '保留我的备注');
  await popup.screenshot(join(evidence,'popup.png'));
  await page.screenshot({path:join(evidence,'chinese.png')});
  await popup.choose('original');
  await until(() => page.locator('article').innerHTML(), value => value === articleBefore, '未精确恢复原文结构');
  await popup.close();
  await start.click();
  await until(() => blocks.allInnerTexts(), texts => texts.every((text,i) => text === chinese[i]), '未恢复上次译文偏好');
  assert.equal(batches.filter(event => event.phase === 'sent').length, 3);
  console.log('PASS A01–A03 · 安装、设置、三种显示方式与缓存');

  const next = await context.newPage();
  await next.goto(origin);
  const nextButton = next.getByRole('button', {name:'翻译此页'});
  await nextButton.waitFor();
  const withdrawal = await observeTranslation(context, next, extensionUrl);
  const nextBlocks = next.locator(sections);
  assert.deepEqual(await nextBlocks.allInnerTexts(), english);
  await nextButton.click();
  await until(() => withdrawal, events => events.filter(event => event.phase === 'sent').length === 2, '第二批未发出');
  assert.deepEqual(await nextBlocks.allInnerTexts(), [...chinese.slice(0,2), ...english.slice(2)]);
  await next.getByRole('button', {name:'显示原文'}).click();
  const afterClick = await next.evaluate(() => Math.round(performance.now()));
  assert.deepEqual(await nextBlocks.allInnerTexts(), english);
  assert.equal(withdrawal.filter(event => event.phase === 'returned').length, 1, '第二批已经过早返回');
  await until(() => withdrawal, events => events.filter(event => event.phase === 'returned').length === 2, '未实际观察到第二批迟到响应');
  assert.deepEqual(await nextBlocks.allInnerTexts(), english);
  assert.equal(withdrawal.filter(event => event.phase === 'sent').length, 2, '撤回后发出了第三批');
  await next.screenshot({path:join(evidence,'restored.png')});
  assert.deepEqual(errors, []);
  assert.deepEqual(offsiteRequests, []);
  const browserSession = await context.newCDPSession(next);
  const browserInfo = await browserSession.send('Browser.getVersion');
  await browserSession.detach();
  const report = {
    extensionVersion: manifest.version, browser: browserInfo.product, userAgent: browserInfo.userAgent,
    runAt: new Date().toISOString(), profile: 'fresh temporary profile', popup: 'chrome.action.openPopup, native toolbar target, CDP mouse input',
    checks: ['A01 local install and demo setting', 'A02 six bilingual blocks', 'A03 three modes and zero new calls on cache hits', 'A04 confirmed late response after restore'],
    fullRead: batches, withdrawal: { events: withdrawal, originalRestoredAt:afterClick, originalRestored: true, restoredBlocks: english.length },
    offsiteRequests, pageErrors:errors,
  };
  await writeFile(join(evidence,'acceptance.json'), JSON.stringify(report,null,2) + '\n');
  console.log('PASS A04 · 第二批迟到，原文保留，第三批未发送；扩展与页面对外请求 0');
} finally {
  await context?.close();
  await new Promise(resolve => server.close(resolve));
}
