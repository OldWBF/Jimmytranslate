// Runs in the content script's isolated world before content.js.
const jimmyReading = (() => {
  const headerSelector = 'th,thead td,[role=columnheader],[aria-sort],[data-column-header],' +
    ':is(table,[role=table],[role=grid],[role=treegrid]) [role=header]';
  const blockSelector = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,figcaption,dt,dd,' + headerSelector;
  const protectedElements = 'input,select,textarea,[role=textbox],[role=combobox],noscript,script,style,pre,svg,math,jimmytranslate-controls,[inert],[hidden],[aria-hidden=true],[translate=no],[data-jimmytranslate-translation]';
  const regions = 'nav,[role=navigation],footer,[role=contentinfo],[role=toolbar],[role=menubar],[role=menu]';
  const controls = 'button,[role=button],a[href],[role=link],summary,[role=tab],[role=menuitem]';
  const skip = regions + ',form,' + protectedElements;
  const verbatim = 'code,kbd,samp,var';
  const maxChars = 2000;
  let nextId = 0;

  function painted(element) {
    if (!element.getClientRects().length || getComputedStyle(element).visibility !== 'visible') return false;
    if (element.checkVisibility && !element.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) return false;
    for (let details = element.closest('details:not([open])'); details; details = details.parentElement?.closest('details:not([open])')) {
      if (!details.querySelector(':scope > summary')?.contains(element)) return false;
    }
    return true;
  }

  function visible(element, header = null) {
    const button = element.closest('button,[role=button]');
    if (button && !(button === element && element.matches(headerSelector)) && !header?.contains(button)) return false;
    return !element.closest(skip) && !element.isContentEditable && painted(element);
  }

  // Text inside an article link remains part of its paragraph. Additional UI
  // records are collected only after the body records claim their text nodes.
  function interfaceOwner(node) {
    if (!node.data.trim() || !/[^\s\d.,%+\-]/u.test(node.data)) return null;
    const element = node.parentElement;
    if (element.isContentEditable || element.closest(protectedElements) || !painted(element)) return null;
    const buttonOrLink = element.closest(controls);
    if (element.closest('form') && !buttonOrLink?.matches('button,[role=button]')) return null;
    if (buttonOrLink) return buttonOrLink;
    const region = element.closest(regions);
    if (!region) return null;
    const block = element.closest(blockSelector);
    return block && region.contains(block) ? block : element;
  }

  function extraRecords(cache, records) {
    const claimed = new Set(records.flatMap(record => record.rows.map(row => row.node)));
    const owners = new Map();
    const selector = regions + ',' + controls;
    for (const root of document.querySelectorAll(selector)) {
      if (root.parentElement?.closest(selector)) continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (claimed.has(node)) continue;
        const owner = interfaceOwner(node);
        if (!owner) continue;
        const nodes = owners.get(owner) || [];
        nodes.push(node);
        owners.set(owner, nodes);
      }
    }
    for (const [owner, nodes] of owners) {
      const old = cache.get(owner);
      const record = old?.interfaceText && matches(old) ? old : newRecord(owner, true, nodes);
      if (record) {
        cache.set(owner, record);
        records.push(record);
      }
    }
  }

  // Keep opaque pieces in the local node snapshot so bilingual lines can reproduce
  // inline code, URLs and existing Chinese without ever including them in a request.
  const protectedText = /((?:https?:\/\/|www\.)[^\s<>"\u3400-\u9fff]+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"\u3400-\u9fff]*)?|[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}|[\p{Script=Han}\u3000-\u303f\uff01-\uff60]+)/giu;
  function splitLong(text) {
    const pieces = [];
    let start = 0;
    while (text.length - start > maxChars) {
      const prefix = text.slice(start, start + maxChars);
      const sentences = [...prefix.matchAll(/[.!?](?:\s+|$)/g)];
      const last = sentences.at(-1);
      let length = last ? last.index + last[0].length : prefix.lastIndexOf(' ') + 1;
      if (length < 1) length = maxChars;
      if (/[\uD800-\uDBFF]/.test(prefix[length - 1])) length -= 1;
      pieces.push(text.slice(start, start + length));
      start += length;
    }
    pieces.push(text.slice(start));
    return pieces;
  }

  function partsOf(node) {
    if (node.parentElement.closest(verbatim)) return [{text:node.data, local:true}];
    return node.data.split(protectedText).flatMap((text, index) => {
      if (!text) return [];
      if (index % 2 || !text.trim()) return [{text, local:true}];
      return splitLong(text).map(source => ({text:source, local:!source.trim()}));
    });
  }

  function snapshot(element, interfaceText = false) {
    const header = element.matches(headerSelector) ? element : null;
    const nodes = [];
    const buttonLabels = new Map();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (interfaceText) {
        if (interfaceOwner(node) === element) nodes.push(node);
        continue;
      }
      const owner = parent.closest(headerSelector) || parent.closest(blockSelector);
      if (owner && owner !== element) continue;
      if (!visible(parent, header)) continue;
      const button = header && parent.closest('button,[role=button]');
      if (!button || button === element) {
        nodes.push(node);
      } else if (node.data.trim()) {
        const label = buttonLabels.get(button) || [];
        label.push(node);
        buttonLabels.set(button, label);
      }
    }
    // A sortable column may place its entire caption inside a button. If the
    // column owns a separate caption, its menu and action buttons stay untouched.
    if (!nodes.some(node => node.data.trim()) && buttonLabels.size === 1) {
      return buttonLabels.values().next().value;
    }
    return nodes;
  }

  function matches(record) {
    if (!record.element.isConnected || (!record.interfaceText && !visible(record.element))) return false;
    const nodes = snapshot(record.element, record.interfaceText);
    return nodes.length === record.rows.length && record.rows.every((row, i) =>
      nodes[i] === row.node && row.node.data === row.original);
  }

  function newRecord(element, interfaceText = false, nodes = snapshot(element, interfaceText)) {
    const lang = element.closest('[lang]')?.lang;
    if (lang && !/^(?:en|zh|und)(?:-|$)/i.test(lang)) return null;
    const rows = nodes.map(node => ({node, original:node.data, parts:partsOf(node)}));
    const slots = rows.flatMap(row => row.parts).filter(part => !part.local);
    const english = slots.map(slot => slot.text).join(' ');
    if (!/[A-Za-z]{2}/.test(english)) return null;
    const mixed = rows.some(row => /\p{Script=Han}/u.test(row.original));
    if (mixed && !slots.some(slot => /[a-z]{2}/.test(slot.text) &&
        (slot.text.match(/[A-Za-z]+/g) || []).length > 1)) return null;

    // When a standalone word is protected, whitespace and punctuation around it
    // are layout, not material for the model. Keep punctuation-only inline nodes
    // in English-only blocks so the demo dictionary can localize its final stop.
    if (mixed || rows.some(row => row.parts.some(part => part.local && part.text.trim()))) {
      for (const slot of slots) {
        if (!/[A-Za-z]/.test(slot.text) || (mixed && /^\s*[A-Z][\w-]*\s*$/.test(slot.text))) slot.local = true;
      }
    }
    const record = {element, rows, interfaceText, units:[], complete:false, line:null, replaced:false};
    const id = 'p' + (++nextId);
    let unit;
    for (const slot of slots.filter(slot => !slot.local)) {
      if (!unit || unit.length + slot.text.length > maxChars || unit.parts.length >= 100) {
        unit = {id:id + '.u' + (record.units.length + 1), parts:[], length:0, record};
        record.units.push(unit);
      }
      unit.parts.push(slot);
      unit.length += slot.text.length;
    }
    return record.units.length ? record : null;
  }

  function gather(cache, includeInterface = false) {
    const landmarks = [...document.querySelectorAll('main,article,[role=main]')].filter(element => visible(element));
    const roots = landmarks.filter(root => !landmarks.some(other => other !== root && other.contains(root)));
    if (!roots.length) roots.push(document.body);
    const records = [];
    for (const root of roots) {
      for (const element of root.querySelectorAll(blockSelector + ',div')) {
        if (!visible(element)) continue;
        if (element.matches('div') && !element.matches(headerSelector) && (element.closest(blockSelector) || element.querySelector('div,' + blockSelector))) continue;
        const old = cache.get(element);
        const record = old && !old.interfaceText && matches(old) ? old : newRecord(element);
        if (!record) continue;
        cache.set(element, record);
        records.push(record);
      }
    }
    if (includeInterface) extraRecords(cache, records);
    const inView = ({element}) => {
      const box = element.getBoundingClientRect();
      return box.bottom > 0 && box.top < innerHeight;
    };
    records.sort((left, right) => Number(inView(right)) - Number(inView(left)));
    return {records, scope: roots[0]};
  }

  function restore(record) {
    record.line?.remove();
    record.line = null;
    if (!record.replaced) return;
    for (const row of record.rows) if (row.node.data === row.translation) row.node.data = row.original;
    record.replaced = false;
  }

  function render(record, mode) {
    restore(record);
    if (!record.complete || mode === 'original' || !matches(record)) return;
    for (const row of record.rows) {
      row.translation = row.parts.map(part => part.local ? part.text : part.translation).join('');
    }
    if (mode === 'chinese') {
      for (const row of record.rows) {
        if (row.original !== row.translation) row.node.data = row.translation;
      }
      record.replaced = true;
      return;
    }
    const line = document.createElement('span');
    line.lang = 'zh-CN';
    line.dataset.jimmytranslateTranslation = '';
    line.style.cssText = 'display:block;margin-block:.28em .14em;padding-inline-start:.55em;border-inline-start:2px solid #71a48d;font-weight:normal;line-height:1.55;';
    line.textContent = record.rows.map(row => row.translation).join('');
    record.line = line;
    if (record.interfaceText || record.element.matches(headerSelector)) {
      const label = record.rows.filter(row => row.original.trim()).at(-1);
      line.style.cssText = 'display:inline;margin-inline-start:.35em;font-size:.92em;pointer-events:none;';
      label.node.after(line);
      return;
    }
    const nested = [...record.element.children].find(child => child.matches('ul,ol,' + blockSelector));
    record.element.insertBefore(line, nested || null);
  }

  function refresh(record, cache) {
    if (record.complete || matches(record)) return record;
    if (!record.element.isConnected || (!record.interfaceText && !visible(record.element))) return null;
    const updated = newRecord(record.element, record.interfaceText);
    if (updated) cache.set(record.element, updated);
    return updated;
  }

  function* batches(records, limit) {
    let batch = [];
    let size = 0;
    for (const record of records) {
      if (record.complete) continue;
      for (const unit of record.units) {
        if (unit.done) continue;
        if (batch.length >= limit || size + unit.length > maxChars) {
          yield batch;
          batch = [];
          size = 0;
        }
        batch.push(unit);
        size += unit.length;
      }
    }
    if (batch.length) yield batch;
  }

  return {gather, matches, restore, render, batches, refresh};
})();
