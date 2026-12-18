(() => {
  'use strict';
  if (window !== window.top || document.contentType !== 'text/html') return;

  let cache = new WeakMap();
  let records = [];
  let scope = null;
  let mode = 'original';
  let provider = 'deepseek';
  let expertId = 'general';
  let revision = null;
  let starting = false;
  let requests = 0;
  let generation = 0;
  let address = route();
  let status = '正在显示原文';
  let activeRun = null;
  let hideTimer;
  const documentId = [...crypto.getRandomValues(new Uint32Array(2))].join('-');
  const errors = {
    'missing-key':'请先在设置中填写所选模型的 API Key',
    auth:'模型服务拒绝了请求，请检查设置中的 API Key 和模型访问权限',
    balance:'模型服务余额不足，请检查账户余额',
    'rate-limit':'模型服务已触发限流，请稍后重试',
    network:'网络连接失败，请检查网络后重试',
    timeout:'翻译请求超时，请稍后重试',
    service:'翻译服务暂不可用，请稍后重试',
    config:'模型或请求配置有误，请检查扩展版本或服务配置',
    format:'返回的译文格式异常，未完成的段落已保留原文',
    cancelled:'翻译已取消，未完成的段落已保留原文',
    changed:'翻译配置已更新，请重新点球',
    disabled:'请先启用本地演示',
    permission:'所选模型缺少访问权限，请在设置中授权',
  };

  const host = document.createElement('jimmytranslate-controls');
  host.style.cssText = 'all:initial!important;position:fixed!important;right:16px!important;top:44%!important;z-index:2147483647!important;';
  const shadow = host.attachShadow({mode: 'open'});
  const styles = new CSSStyleSheet();
  styles.replaceSync(`
    .controls {position:relative;display:block;width:46px;height:46px;font:14px/1.5 "Inter","PingFang SC",system-ui,sans-serif}
    button {font:inherit;cursor:pointer}
    button:focus-visible {outline:3px solid #ee9a38;outline-offset:3px}
    .ball {position:relative;display:grid;place-items:center;width:46px;height:46px;padding:0;
      border:1px solid #ffcb89;border-radius:50%;background:linear-gradient(145deg,#f79c38,#bd3a12 83%);
      box-shadow:inset 0 1px 1px #fff5db99,0 3px 12px #7c2c164d;color:#fff9ed;
      cursor:grab;touch-action:none;user-select:none}
    .ball:hover {filter:brightness(1.08)}
    .ball[data-dragging] {cursor:grabbing}
    .ball .glyph {font:700 24px/1 "Songti SC","Noto Serif CJK SC",serif;
      text-shadow:0 1px 1px #76280c99;transform:rotate(-9deg) translate(-1px,1px);pointer-events:none}
    .ball .glint {position:absolute;right:7px;top:6px;font:11px/1 system-ui;pointer-events:none}
    .close {position:absolute;top:-7px;right:-7px;display:grid;place-items:center;padding:0;
      width:21px;height:21px;border:1px solid #e9bc9a;border-radius:50%;background:#fff8ed;
      color:#743314;box-shadow:0 1px 4px #63240d30;font:16px/1 system-ui}
    .close:hover {background:#ffe1c3}
    .notice {position:absolute;top:0;right:calc(100% + 8px);display:flex;align-items:center;gap:8px;
      width:max-content;max-width:min(var(--notice-space,65vw),330px);box-sizing:border-box;
      border:1px solid #cbd9d1;border-radius:10px;padding:7px 12px;color:#173c31;
      background:#fff;box-shadow:0 2px 9px #163c3617;overflow-wrap:anywhere}
    .controls[data-notice-right] .notice {right:auto;left:calc(100% + 8px)}
    .controls[data-notice-above] .notice {top:auto;bottom:0}
    .settings {white-space:nowrap;color:#15563e;border:0;border-bottom:1px solid currentColor;background:none;padding:0}
    [hidden] {display:none!important}
  `);
  shadow.adoptedStyleSheets = [styles];
  const controls = document.createElement('div');
  controls.className = 'controls';
  const notice = document.createElement('div');
  notice.className = 'notice';
  notice.hidden = true;
  const message = document.createElement('span');
  message.setAttribute('role', 'status');
  const settings = document.createElement('button');
  settings.type = 'button';
  settings.className = 'settings';
  settings.textContent = '去设置';
  settings.hidden = true;
  const ball = document.createElement('button');
  ball.type = 'button';
  ball.className = 'ball';
  const glyph = document.createElement('span');
  glyph.className = 'glyph';
  glyph.textContent = '譯';
  glyph.setAttribute('aria-hidden', 'true');
  const glint = document.createElement('span');
  glint.className = 'glint';
  glint.textContent = '✦';
  glint.setAttribute('aria-hidden', 'true');
  ball.append(glyph, glint);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'close';
  close.textContent = '×';
  close.setAttribute('aria-label', '关闭悬浮球');
  close.title = '关闭悬浮球';
  let position = null;
  let movedLocally = false;
  let visibilityChangedLocally = false;
  let floatingReady = false;
  let drag = null;
  let suppressClick = false;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'settings';
  retry.textContent = '重试未完成';
  retry.hidden = true;
  notice.append(message, settings, retry);
  controls.append(notice, ball, close);
  controls.hidden = true;
  shadow.append(controls);
  document.documentElement.append(host);
  labelButton();

  function labelButton() {
    const active = mode !== 'original' || starting;
    const label = active ? '显示原文' : '翻译此页';
    ball.setAttribute('aria-label', label);
    ball.setAttribute('aria-pressed', String(active));
    ball.title = label + '（可拖动）';
  }

  function report(text, {configure = false, retryable = false, brief = false} = {}) {
    clearTimeout(hideTimer);
    status = text;
    message.textContent = text;
    settings.hidden = !configure;
    retry.hidden = !retryable;
    notice.hidden = !text;
    if (brief) hideTimer = setTimeout(() => { notice.hidden = true; }, 2500);
  }

  function route() {
    return location.origin + location.pathname + location.search;
  }

  function state() {
    return {mode, provider, requests, status, floatingVisible: floatingReady ? !controls.hidden : null};
  }

  function cancel() {
    if (!activeRun) return;
    const runId = activeRun;
    activeRun = null;
    chrome.runtime.sendMessage({type:'cancel', runId}).catch(() => {});
  }

  function original() {
    ++generation;
    cancel();
    starting = false;
    mode = 'original';
    records.forEach(jimmyReading.restore);
    records = [];
    scope = null;
    labelButton();
    report('正在显示原文', {brief:true});
  }

  function resetCache() {
    original();
    cache = new WeakMap();
    requests = 0;
  }

  function checkDocument() {
    const next = route();
    if (address !== next || (scope && !scope.isConnected)) {
      resetCache();
      address = next;
    }
  }

  function progress() {
    const completed = records.filter(record => record.complete).length;
    return '已译 ' + completed + '/' + records.length + ' 段';
  }

  function accept(batch, results) {
    for (const unit of batch) {
      const match = results.filter(result => result?.id === unit.id);
      if (match.length !== 1 || !jimmyReading.matches(unit.record)) continue;
      const texts = match[0].texts;
      if (!Array.isArray(texts) || texts.length !== unit.parts.length ||
          !texts.every(text => typeof text === 'string' && text.trim())) continue;
      unit.parts.forEach((part, i) => { part.translation = texts[i]; });
      unit.done = true;
      if (unit.record.units.every(piece => piece.done)) {
        unit.record.complete = true;
        jimmyReading.render(unit.record, mode);
      }
    }
  }

  function cleanContext(text, limit) {
    return text.replace(/(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s<>]+|[\w.%+-]+@[\w.-]+\.[a-z]{2,}|\b(?:[a-z\d-]+\.)+[a-z]{2,}(?:\/[^\s<>]*)?/gi, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
  }

  function buildContextIndex() {
    const groups = new Map();
    const positions = new Map();
    const bodyRecords = records.filter(record => !record.interfaceText && record.element.isConnected);
    bodyRecords.sort((a, b) => a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    for (const record of bodyRecords) {
      const section = record.element.closest('article,[role=article],main,[role=main]') ?? scope;
      let group = groups.get(section);
      if (!group) groups.set(section, group = {records:[], heading:'', headingRecord:null});
      const heading = record.element.matches('h1,h2,h3,h4,h5,h6,[role=heading]');
      const original = record.rows.filter(row => row.node.parentElement &&
        !row.node.parentElement.closest('a,[role=link],button,[role=button],form,[contenteditable]'))
        .flatMap(row => row.parts.filter(part => !part.local).map(part => part.text)).join(' ');
      const text = cleanContext(original, heading ? 120 : 180);
      if (heading) {
        group.heading = text;
        group.headingRecord = record;
      }
      positions.set(record, {group, index:group.records.length, heading:group.heading, headingRecord:group.headingRecord});
      group.records.push(heading ? '' : text);
    }
    const title = cleanContext(document.title, 120);
    return batch => {
      const positionsInBatch = batch.map(unit => positions.get(unit.record));
      const firstText = positionsInBatch.find(position => position?.group.records[position.index]);
      const first = firstText ?? positionsInBatch.find(Boolean);
      if (!first) return title ? {title} : undefined;
      const {group,index,heading} = first;
      const nearby = [group.records[index - 1], group.records[index + 1]].filter(Boolean);
      const appliesTo = batch.filter((_unit, i) => {
        const position = positionsInBatch[i];
        return position?.group === group && position.headingRecord === first.headingRecord;
      }).map(unit => unit.id);
      if (!title && !heading && !nearby.length) return undefined;
      return {title,heading,nearby,appliesTo};
    };
  }

  async function translate() {
    const token = ++generation;
    const runId = documentId + '-' + token;
    activeRun = runId;
    report(progress());
    let failure = null;
    let retryAfterSeconds;
    try {
      const expertContext = provider !== 'demo' && expertId !== 'general' ? buildContextIndex() : null;
      for (const group of jimmyReading.batches(records, provider === 'demo' ? 2 : 8)) {
        checkDocument();
        if (generation !== token) return;
        const batch = group.filter(unit => jimmyReading.matches(unit.record));
        if (!batch.length) continue;
        ++requests;
        const context = expertContext?.(batch);
        const response = await chrome.runtime.sendMessage({
          type:'translate', provider, revision, runId,
          ...(context ? {context} : {}),
          segments: batch.map(unit => ({id:unit.id, texts:unit.parts.map(part => part.text)})),
        });
        checkDocument();
        if (generation !== token) return;
        if (response?.error && response.error !== 'format') {
          failure = response.error;
          retryAfterSeconds = response.retryAfterSeconds;
          break;
        }
        if (Array.isArray(response?.segments)) accept(batch, response.segments);
        report(progress());
      }
    } catch {
      failure = 'network';
    } finally {
      if (activeRun === runId) activeRun = null;
    }
    if (token !== generation) return;
    if (failure === 'changed') {
      resetCache();
      report(errors.changed, {brief:true});
      return;
    }
    if (failure) {
      const configure = ['missing-key','auth','disabled','config','permission'].includes(failure);
      const wait = failure === 'rate-limit' && Number.isSafeInteger(retryAfterSeconds)
        ? '（建议等待 ' + retryAfterSeconds + ' 秒）' : '';
      report((errors[failure] || errors.service) + wait, {configure, retryable:true});
    } else if (records.some(record => !record.complete)) {
      if (provider === 'demo') report(progress() + '，其余保留原文（样例词表未覆盖）');
      else report(progress() + '。' + errors.format, {retryable:true});
    } else {
      report(progress(), {brief:true});
    }
  }

  function applyConfig(config) {
    const currentProvider = config.provider || 'demo';
    const currentRevision = config.revision ?? 0;
    if (revision !== null && (currentRevision !== revision || currentProvider !== provider)) {
      cache = new WeakMap();
      requests = 0;
    }
    provider = currentProvider;
    expertId = config.expertId ?? 'general';
    revision = currentRevision;
  }

  async function show(requested) {
    checkDocument();
    if (requested === 'original') {
      original();
      return state();
    }
    if (mode !== 'original') {
      if (requested && requested !== mode) {
        mode = requested;
        records.forEach(record => jimmyReading.render(record, mode));
        await chrome.runtime.sendMessage({type:'setPreferred', mode});
      }
      return state();
    }
    const token = ++generation;
    starting = true;
    labelButton();
    try {
      const config = await chrome.runtime.sendMessage({type:'getSettings'});
      checkDocument();
      if (token !== generation) return state();
      starting = false;
      if (!config || config.error) throw new Error('Settings unavailable');
      applyConfig(config);
      if (provider === 'demo' ? !config.enabled : !config.hasKey) {
        labelButton();
        report(errors[provider === 'demo' ? 'disabled' : 'missing-key'], {configure:true});
        return state();
      }
      mode = requested || (config.preferred === 'chinese' ? 'chinese' : 'bilingual');
      labelButton();
      ({records, scope} = jimmyReading.gather(cache, config.includeInterface === true));
      if (requested) {
        await chrome.runtime.sendMessage({type:'setPreferred', mode:requested});
        if (generation !== token) return state();
      }
      if (!records.length) {
        original();
        report('未找到可翻译的英文正文', {brief:true});
      } else {
        for (const record of records) if (record.complete) jimmyReading.render(record, mode);
        void translate();
      }
    } catch {
      if (token === generation) {
        original();
        report('扩展连接已断开，请刷新页面');
      }
    }
    return state();
  }

  function placeFloatingBall() {
    const size = 46;
    const margin = 10;
    const clamp = (value, viewport) => Math.max(margin, Math.min(value, viewport - size - margin));
    const x = clamp(position?.x ?? innerWidth - size - 16, innerWidth);
    const y = clamp(position?.y ?? innerHeight * 0.44, innerHeight);
    host.style.setProperty('right', 'auto', 'important');
    host.style.setProperty('left', x + 'px', 'important');
    host.style.setProperty('top', y + 'px', 'important');
    const rightSpace = innerWidth - x - size;
    controls.toggleAttribute('data-notice-right', rightSpace > x);
    controls.toggleAttribute('data-notice-above', y > innerHeight * 0.65);
    controls.style.setProperty('--notice-space', Math.max(0, Math.max(rightSpace, x) - 16) + 'px');
  }

  async function setFloatingVisible(visible) {
    visibilityChangedLocally = true;
    floatingReady = true;
    controls.hidden = !visible;
    const saved = await chrome.runtime.sendMessage({type:'setFloatingBall', visible}).catch(() => null);
    return {...state(), floatingSaveFailed: saved?.ok !== true};
  }

  async function restoreFloatingBall() {
    let saved;
    try { saved = await chrome.runtime.sendMessage({type:'getFloatingBall'}); } catch { /* Use defaults. */ }
    if (!movedLocally) position = saved?.position ?? null;
    if (!visibilityChangedLocally) controls.hidden = saved?.visible === false;
    floatingReady = true;
    placeFloatingBall();
  }

  ball.addEventListener('pointerdown', event => {
    if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    const bounds = ball.getBoundingClientRect();
    drag = {id:event.pointerId, x:event.clientX, y:event.clientY, left:bounds.left, top:bounds.top};
  });
  window.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!suppressClick && Math.hypot(dx, dy) < 6) return;
    if (!suppressClick) {
      suppressClick = true;
      movedLocally = true;
      ball.setPointerCapture(event.pointerId);
      ball.setAttribute('data-dragging', '');
    }
    position = {x:drag.left + dx, y:drag.top + dy};
    placeFloatingBall();
  });
  function finishDrag(event) {
    if (!drag || event.pointerId !== drag.id) return;
    drag = null;
    ball.removeAttribute('data-dragging');
    if (!suppressClick) return;
    const bounds = ball.getBoundingClientRect();
    position = {x:bounds.left, y:bounds.top};
    chrome.runtime.sendMessage({type:'setFloatingBall', position}).catch(() => {});
  }
  window.addEventListener('pointerup', finishDrag);
  window.addEventListener('pointercancel', finishDrag);
  window.addEventListener('blur', () => {
    drag = null;
    ball.removeAttribute('data-dragging');
  });
  window.addEventListener('resize', placeFloatingBall);
  close.addEventListener('click', event => {
    if (event.isTrusted) void setFloatingVisible(false);
  });
  void restoreFloatingBall();

  ball.addEventListener('click', event => {
    if (!event.isTrusted || (suppressClick && event.detail > 0)) return;
    if (starting || mode !== 'original') original();
    else void show();
  });
  settings.addEventListener('click', event => {
    if (event.isTrusted) chrome.runtime.sendMessage({type:'openSettings'}).catch(() => report('请从扩展菜单进入设置'));
  });
  retry.addEventListener('click', event => {
    if (!event.isTrusted || activeRun || mode === 'original') return;
    checkDocument();
    if (mode === 'original') return;
    // A site may replace the source while a request is in flight. Refresh only
    // the original selection, keeping successful IDs and completed long chunks.
    records = records.map(record => jimmyReading.refresh(record, cache)).filter(Boolean);
    void translate();
  });

  async function syncProvider(expectedGeneration) {
    try {
      const config = await chrome.runtime.sendMessage({type:'getSettings'});
      if (generation === expectedGeneration && config && !config.error) applyConfig(config);
    } catch { /* Chrome may have reloaded the extension while this tab was idle. */ }
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return;
    checkDocument();
    if (msg?.type === 'pageState') reply(state());
    if (msg?.type === 'setFloatingVisibility' && typeof msg.visible === 'boolean') {
      setFloatingVisible(msg.visible).then(reply);
      return true;
    }
    if (msg?.type === 'configChanged' && msg.revision !== revision) {
      resetCache();
      revision = msg.revision;
      report(errors.changed, {brief:true});
      void syncProvider(generation);
      reply(state());
    }
    if (msg?.type === 'setMode' && ['original', 'bilingual', 'chinese'].includes(msg.mode)) {
      show(msg.mode).then(reply, () => reply(state()));
      return true;
    }
  });
  window.addEventListener('popstate', checkDocument);
  window.navigation?.addEventListener('currententrychange', checkDocument);
  window.addEventListener('pagehide', original);
  void syncProvider(generation);
})();
