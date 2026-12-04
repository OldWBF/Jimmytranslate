import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';

const browser = await chromium.launch({channel:'chromium', executablePath:process.env.JIMMY_CHROMIUM_PATH || undefined});
const page = await browser.newPage();
const longSource = 'A detailed account of this update. '.repeat(130);
try {
  await page.route('http://article.test/', route => route.fulfill({contentType:'text/html; charset=utf-8', body:
    '<main><nav>Private navigation</nav><p id="mixed">Read the <code>SECRET_CODE</code> guide. 中文保留 Visit https://private.test/path and docs.example.org/private now.</p>' +
    '<p id="long">' + longSource + '</p><p id="last">Read <a href="/private-link">the manual</a>.</p>' +
    '<p>支持 API 调用</p><p>提供 DeepSeek 翻译</p><p hidden>Secret hidden text</p><form><p>Secret field</p></form></main>'}));
  await page.goto('http://article.test/');
  await page.evaluate(() => {
    let handler;
    window.sent = [];
    window.deferred = [];
    window.chrome.runtime = {
      id:'test', onMessage:{addListener(listener){handler = listener;}},
      sendMessage(msg) {
        if (msg.type === 'translate') {
          window.sent.push(msg);
          return new Promise(resolve => window.deferred.push(resolve));
        }
        if (msg.type === 'getSettings') return Promise.resolve({provider:'deepseek', hasKey:true, revision:1, preferred:'chinese', enabled:true});
        return Promise.resolve({});
      },
    };
    window.reply = (skipId) => {
      const current = window.sent.at(-1);
      window.deferred.shift()({segments: current.segments.filter(segment => segment.id !== skipId)
        .map(segment => ({id:segment.id, texts:segment.texts.map(() => '译文')}))});
    };
  });
  for (const file of ['reading-dom.js','content.js']) {
    const path = fileURLToPath(new URL('../extension/' + file, import.meta.url));
    if (existsSync(path)) await page.addScriptTag({path});
  }
  await page.getByRole('button',{name:'翻译此页'}).click();
  await page.waitForFunction(() => window.sent.length > 0);
  assert.equal(await page.evaluate(() => sent[0].provider), 'deepseek', 'must bind requests to configured provider');
  let missing;
  for (let index = 0; index < 12; ++index) {
    await page.waitForFunction(() => deferred.length === 1);
    const batch = await page.evaluate(() => sent.at(-1).segments);
    assert.ok(batch.length <= 8);
    assert.ok(batch.flatMap(s => s.texts).join('').length <= 2000, 'batch limit including split paragraphs');
    const outbound = batch.flatMap(s => s.texts).join('');
    assert.doesNotMatch(outbound, /SECRET|private|docs.example|中文保留|Secret|支持|API|DeepSeek|Private navigation/);
    const last = batch.find(s => s.texts.some(t => t.includes('manual')));
    if (last) missing = last.id;
    if (index === 0) assert.equal(await page.locator('#long').textContent(), longSource);
    await page.evaluate(id => reply(id), last?.id || null);
    if (last) break;
  }
  assert.ok(missing);
  await page.getByRole('button',{name:'重试未完成'}).waitFor();
  assert.ok((await page.locator('#mixed').textContent()).includes('SECRET_CODE'));
  assert.ok((await page.locator('#mixed').textContent()).includes('中文保留'));
  assert.ok((await page.locator('#mixed').textContent()).includes('https://private.test/path'));
  assert.ok((await page.locator('#long').textContent()).includes('译文'));
  assert.equal(await page.locator('#last').textContent(), 'Read the manual.');
  await page.getByRole('button',{name:'重试未完成'}).click();
  await page.waitForFunction(() => deferred.length === 1);
  assert.deepEqual(await page.evaluate(() => sent.at(-1).segments.map(s => s.id)), [missing]);
  await page.evaluate(() => reply());
  await page.waitForFunction(() => document.querySelector('#last a').textContent.includes('译文'));
  await page.getByRole('button',{name:'显示原文'}).click();
  assert.equal(await page.locator('#long').textContent(), longSource);
  assert.equal(await page.locator('#last').textContent(), 'Read the manual.');
  await page.locator('#last a').evaluate(node => { node.textContent = 'the revised manual'; });
  await page.getByRole('button',{name:'翻译此页'}).click();
  await page.waitForFunction(() => deferred.length === 1);
  await page.locator('#last a').evaluate(node => { node.textContent = 'the newest manual'; });
  await page.evaluate(() => reply());
  await page.getByRole('button',{name:'重试未完成'}).waitFor();
  assert.equal(await page.locator('#last a').textContent(), 'the newest manual');
  await page.getByRole('button',{name:'重试未完成'}).click();
  await page.waitForFunction(() => deferred.length === 1, null, {timeout:1400});
  assert.ok(await page.evaluate(() => sent.at(-1).segments.flatMap(s=>s.texts).includes('the newest manual')));
  await page.evaluate(() => deferred.shift()({error:'rate-limit',retryAfterSeconds:8}));
  await page.getByText('8 秒', {exact:false}).waitFor({timeout:1400});
  // A native sort button and an ARIA grid heading must keep their original elements and events.
  await page.setContent(`<nav><button>News</button></nav><main>
    <div><button>Filters</button><button>Settings</button></div>
    <table><thead><tr><th><button id="sort"><span>Total Liquidity</span><svg aria-hidden="true"></svg></button></th>
    <th>Trading Volume <button aria-haspopup="menu">Column options</button></th></tr></thead></table>
    <div role="grid"><div role="row"><div role="columnheader" aria-sort="none"><span>Best Fixed APY</span></div></div></div>
    <div role="table"><div role="row"><div role="cell"><div role="header" class="pp-grid-th">
      <button aria-haspopup="dialog"><div><div class="flex-col"><span><div class="text-sea-400">Total Liquidity</div></span></div></div></button>
    </div></div><div role="cell"><div role="header" class="pp-grid-th"><button><span>Best Fixed APY</span></button></div></div></div></div>
    </main><footer><h3>Our mission</h3></footer>`);
  const headers = await page.evaluate(() => {
    const cache = new WeakMap();
    const records = jimmyReading.gather(cache).records;
    const source = records.map(record => record.units.flatMap(unit => unit.parts.map(part => part.text)).join('').trim());
    const values = ['总流动性','交易量','最佳固定年化收益率'];
    const lookup = new Map([['Total Liquidity', values[0]], ['Trading Volume', values[1]], ['Best Fixed APY', values[2]]]);
    const button = document.querySelector('#sort');
    const icon = button.querySelector('svg');
    let clicks = 0;
    button.addEventListener('click', () => ++clicks);
    const before = document.querySelector('main').innerHTML;
    for (const record of records) {
      for (const unit of record.units) for (const part of unit.parts) part.translation = lookup.get(part.text.trim()) || part.text;
      record.complete = true;
      jimmyReading.render(record,'bilingual');
    }
    const labels = [...document.querySelectorAll('[data-jimmytranslate-translation]')].map(line => line.textContent.trim());
    button.click();
    records.forEach(record => jimmyReading.render(record,'chinese'));
    const localized = button.textContent;
    button.click();
    records.forEach(jimmyReading.restore);
    return {source,labels,localized,clicks,same:button===document.querySelector('#sort')&&icon===button.querySelector('svg'),
      restored:before===document.querySelector('main').innerHTML};
  });
  assert.deepEqual(headers.source, ['Total Liquidity','Trading Volume','Best Fixed APY','Total Liquidity','Best Fixed APY']);
  assert.deepEqual(headers.labels, ['总流动性','交易量','最佳固定年化收益率','总流动性','最佳固定年化收益率']);
  assert.equal(headers.localized, '总流动性');
  assert.equal(headers.clicks, 2);
  assert.ok(headers.same && headers.restored);
  console.log('PASS sortable native and ARIA table headings, unchanged toolbar and navigation');
  await page.setContent(`<header><nav><a id="news" href="#news"><span>News</span></a>
    <button id="policy"><svg aria-hidden="true"></svg><span>Research</span></button>
    <div hidden><a href="/unused">Hidden menu</a></div><div style="opacity:0"><button>Invisible panel</button></div>
    </nav></header><main><p>Read the <a href="/not-transmitted">market report</a>.</p>
    <div role="toolbar"><button id="filter"><span>Filters</span><span id="badge">2</span></button>
    <button id="settings"><span><span>Settings</span></span></button></div>
    <form><textarea>Private field</textarea><input value="Private input"><p>Private form</p></form>
    </main><footer><h3>Our mission</h3><section><details><summary id="expand">Log in</summary>
      <a href="/private">Closed panel</a></details></section><span>Accessibility</span></footer>`);
  const result = await page.evaluate(() => {
    // Pendle mounts its Settings control inside another trigger at runtime.
    const settings = document.querySelector('#settings');
    const trigger = document.createElement('button');
    settings.before(trigger);
    trigger.append(settings);
    const cache = new WeakMap();
    const defaultRecords = jimmyReading.gather(cache).records;
    const records = jimmyReading.gather(cache,true).records;
    const source = list => list.map(record => record.units.flatMap(unit => unit.parts.map(part => part.text)).join('').trim());
    const before = document.body.innerHTML;
    const filter = document.querySelector('#filter');
    const badge = document.querySelector('#badge');
    const link = document.querySelector('#news');
    const summary = document.querySelector('#expand');
    let clicks = 0;
    filter.addEventListener('click', () => ++clicks);
    for (const record of records) {
      for (const unit of record.units) for (const part of unit.parts) part.translation = '译' + part.text.trim();
      record.complete = true;
      jimmyReading.render(record,'bilingual');
    }
    const inline = filter.querySelector('[data-jimmytranslate-translation]');
    const inlineVisible = inline?.getBoundingClientRect().width > 0;
    filter.click();
    summary.click();
    const opened = summary.parentElement.open;
    summary.click();
    records.forEach(record => jimmyReading.render(record,'chinese'));
    const chinese = filter.textContent;
    filter.click();
    records.forEach(jimmyReading.restore);
    return {baseline:source(defaultRecords), expanded:source(records), inlineVisible, opened, chinese, clicks,
      unique: new Set(records.flatMap(record => record.rows.map(row => row.node))).size === records.reduce((n,r) => n+r.rows.length,0),
      same: filter===document.querySelector('#filter') && link===document.querySelector('#news') &&
        badge===document.querySelector('#badge') && badge.textContent==='2' && link.hash==='#news', restored:before===document.body.innerHTML};
  });
  const expectedUI = ['News','Research','Filters','Settings','Our mission','Log in','Accessibility'];
  assert.deepEqual(result.baseline,['Read the market report.']);
  assert.deepEqual(result.expanded.sort(), [...result.baseline,...expectedUI].sort());
  assert.equal(result.chinese,'译Filters2');
  assert.equal(result.clicks,2);
  assert.ok(result.opened && result.unique && result.inlineVisible && result.same && result.restored);
  console.log('PASS opt-in navigation, footer and toolbar with interactive controls and private form exclusions');
  const expertPage = await browser.newPage();
  await expertPage.route('http://article.test/expert', route => route.fulfill({contentType:'text/html', body:`
    <!doctype html><html lang="en"><title>Vault guide at https://private.test/title</title>
    <main>
      <article><h2>Redemption terms</h2><p>Tokens mature at quarter end.</p>
        <p>Redeem at maturity using the <a href="https://private.test/target">private link label</a>.</p>
        <p>Principal is settled in the underlying asset.</p>
        <form><textarea>private field value</textarea></form>
      </article>
      <article><h2>Another article</h2><p>Unrelated personal information.</p></article>
    </main></html>`}));
  await expertPage.goto('http://article.test/expert');
  await expertPage.evaluate(() => {
    window.sent = [];
    window.chrome.runtime = {
      id:'test', onMessage:{addListener(){}},
      sendMessage(msg) {
        if (msg.type === 'getSettings') {
          return Promise.resolve({provider:'glm', hasKey:true, revision:1, expertId:'crypto', enabled:true});
        }
        if (msg.type === 'translate') window.sent.push(msg);
        return Promise.resolve({error:'network'});
      },
    };
  });
  for (const file of ['reading-dom.js','content.js']) {
    await expertPage.addScriptTag({path:fileURLToPath(new URL('../extension/' + file, import.meta.url))});
  }
  await expertPage.getByRole('button',{name:'翻译此页'}).click();
  await expertPage.waitForFunction(() => window.sent.length);
  const expertRequest = await expertPage.evaluate(() => sent[0]);
  assert.equal(expertRequest.provider,'glm');
  assert.equal(expertRequest.context?.title,'Vault guide at');
  assert.equal(expertRequest.context?.heading,'Redemption terms');
  assert.match(expertRequest.context.nearby.join(' '), /Redeem at maturity/);
  const relatedIds = expertRequest.segments.filter(segment =>
    !segment.texts.join('').match(/Another article|Unrelated personal information/)).map(segment => segment.id);
  assert.deepEqual(expertRequest.context.appliesTo, relatedIds);
  assert.doesNotMatch(JSON.stringify(expertRequest.context), /private|unrelated/i);
  await expertPage.close();
  console.log('PASS expert context follows the selected article and omits links and field values');
  console.log('PASS page extraction, bounded serial requests, protected text, recovery of failed IDs, full restoration');
} finally { await browser.close(); }
