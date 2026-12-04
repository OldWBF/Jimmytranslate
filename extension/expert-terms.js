const maxCustomExperts = 20;
const reservedMarker = /⟦JT[0-9]+:[0-9]+⟧/g;
const normalizeTerm = text => text.trim().toLowerCase().replace(/[\s\u2010-\u2013-]+/g, ' ');

function readExpertDraft(draft) {
  const {name, base, glossary, style} = draft ?? {};
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 32 ||
      !Object.hasOwn(expertNames, base) || typeof glossary !== 'string' || glossary.length > 12000 ||
      typeof style !== 'string' || style.length > 500) return null;
  const terms = new Map();
  for (const line of glossary.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const separator = line.indexOf('=');
    if (separator < 0) return null;
    const source = line.slice(0, separator).trim();
    const target = line.slice(separator + 1).trim();
    if (!/[A-Za-z]/.test(source) || source.length > 100 || !target || target.length > 100 ||
        /[⟦⟧\u0000-\u001f]/.test(source + target)) return null;
    terms.set(normalizeTerm(source), [source, target]);
  }
  if (terms.size > 100) return null;
  return {name:name.trim(), base, glossary:glossary.trim(), style:style.trim(), terms:[...terms.values()]};
}

const industryRules = Object.freeze({
  security: [
    '区分 authentication（身份验证）、authorization（授权）和 accounting（审计或计费，按语境判定）。',
    '区分漏洞、攻击面、入侵迹象和已确认的入侵。保留 CVE/CWE 编号、版本号和告警级别。'
  ],
  crypto: [
    '区分 APR（年利率）与 APY（年化收益率），保留代币符号、链名、数值、百分比和时间单位。',
    '按协议语境区分赎回、到期、结算、质押和再质押，准确识别本金与收益份额。'
  ],
  aerospace: [
    '按飞行器和所绕天体区分发射、入轨、转移、再入及轨道近点、远点等阶段或位置。',
    '保留任务编号、部件名称、数值、精度和单位，区分推进剂、燃料与氧化剂。'
  ],
});

function cleanExpertContext(context, segments) {
  function text(value, limit) {
    if (typeof value !== 'string') return '';
    return value.slice(0, 1000)
      .replace(/(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s<>]+|[\w.%+-]+@[\w.-]+\.[a-z]{2,}|\b(?:[a-z\d-]+\.)+[a-z]{2,}(?:\/[^\s<>]*)?/gi, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
  }
  const title = text(context?.title, 120);
  const heading = text(context?.heading, 120);
  const nearby = Array.isArray(context?.nearby) ? context.nearby.slice(0,2).map(item => text(item,180)).filter(Boolean) : [];
  const appliesTo = Array.isArray(context?.appliesTo)
    ? segments.filter(({id}) => context.appliesTo.slice(0,8).includes(id)).map(({id}) => id) : [];
  if (!title && !heading && !nearby.length) return undefined;
  return {title, heading, nearby, ...(appliesTo.length ? {appliesTo} : {})};
}

function selectExpert(config) {
  const custom = config.customExperts.find(item => item.id === config.expertId);
  const base = custom?.base ?? config.expertId;
  return {
    name:custom?.name ?? expertNames[base] ?? expertNames.general,
    specialized:Boolean(custom || base !== 'general'),
    rules:industryRules[base] ?? [],
    entries:[...(expertGlossaries[base] ?? []), ...(custom?.terms ?? [])],
    style:custom?.style ?? '',
  };
}

function prepareExpertTerms(fragments, expert) {
  const terminology = Object.create(null);
  const expected = new Map();
  if (!expert?.entries.length) return {fragments, terminology, expected};
  const terms = new Map(expert.entries.map(([source, target]) => [normalizeTerm(source), target]));
  const alternatives = [...terms.keys()].sort((a, b) => b.length - a.length).map(term =>
    term.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s\\u2010-\\u2013-]+'));
  const finder = new RegExp('(^|[^\\p{L}\\p{N}_])(' + alternatives.join('|') + ')(?=$|[^\\p{L}\\p{N}_])', 'giu');
  let namespace = 0;
  while (fragments.some(({text}) => text.includes('⟦JT' + namespace + ':'))) namespace++;
  let count = 0;
  const masked = fragments.map(({id, text}) => {
    const markers = new Set();
    const replacement = text.replace(finder, (_match, boundary, source) => {
      const marker = '⟦JT' + namespace + ':' + (++count) + '⟧';
      terminology[marker] = {source, target:terms.get(normalizeTerm(source))};
      markers.add(marker);
      return boundary + marker;
    });
    if (markers.size) expected.set(id, markers);
    return {id, text:replacement};
  });
  return {fragments:masked, terminology, expected};
}

function restoreExpertTerms(text, fragment, glossary) {
  const expected = glossary.expected.get(fragment.id);
  if (!expected && !glossary.expected.size) return text;
  const seen = new Set();
  let valid = true;
  const restored = text.replace(reservedMarker, marker => {
    if (expected?.has(marker) && !seen.has(marker)) {
      seen.add(marker);
      return glossary.terminology[marker].target;
    }
    if (Object.hasOwn(glossary.terminology, marker) || !fragment.text.includes(marker)) valid = false;
    return marker;
  });
  return valid && seen.size === (expected?.size ?? 0) ? restored : null;
}
