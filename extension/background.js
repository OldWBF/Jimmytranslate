importScripts("deepseek.js");

// Install the access boundary before every service-worker lifetime's first storage operation.
const protectedStorage = chrome.storage.local.setAccessLevel({accessLevel: "TRUSTED_CONTEXTS"});
let configurationWrite = Promise.resolve();
const active = new Map();
const retired = new Map();
const timeBudgetMs = 25000;
const batchDelayMs = 1500;
const phrases = new Map([
  ["Update guide", "更新指南"], ["The update may take up to 10 minutes.", "更新最长可能需要 10 分钟。"],
  ["Before you begin", "开始之前"], ["Keep your device connected.", "请保持设备连接。"],
  ["Do not disconnect the cable.", "请勿拔下线缆。"], ["Read the release notes.", "阅读发行说明。"],
  ["Read", "阅读"], ["Read the", "阅读"], ["release notes", "发行说明"], [".", "。"]
]);

async function readConfig() {
  await protectedStorage;
  const stored = await chrome.storage.local.get({
    enabled: false, provider: null, preferred: "bilingual", apiKey: null, includeInterface: false, revision: 0
  });
  // Versions before 0.2 kept only an enabled switch for the local demo.
  return {...stored, provider: stored.provider ?? (stored.enabled ? "demo" : "deepseek")};
}

function publicSettings(config) {
  const hasKey = Boolean(config.apiKey);
  return {
    enabled: config.provider === "demo" || hasKey,
    preferred: config.preferred, provider: config.provider, hasKey,
    includeInterface: config.includeInterface === true, revision: config.revision
  };
}

async function notifyTabs(revision) {
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.filter(tab => tab.id != null).map(tab =>
    chrome.tabs.sendMessage(tab.id, {type: "configChanged", revision}, {frameId: 0})));
}

async function applyConfig(message) {
  const current = await readConfig();
  let updated;
  switch (message.type) {
    case "setIncludeInterface":
      if (typeof message.enabled !== "boolean") return {error: "config"};
      updated = {includeInterface: message.enabled};
      break;
    case "setEnabled":
      if (typeof message.enabled !== "boolean") return {error: "config"};
      updated = {provider: message.enabled ? "demo" : "deepseek", enabled: message.enabled};
      break;
    case "saveKey": {
      const apiKey = typeof message.key === "string" ? message.key.trim() : "";
      if (!/^[\x21-\x7e]{1,512}$/.test(apiKey)) return {error: "config"};
      updated = {provider: "deepseek", enabled: false, apiKey};
      break;
    }
    case "clearKey":
      updated = {provider: "deepseek", enabled: false, apiKey: null};
      break;
    default:
      return {error: "config"};
  }
  if (Object.entries(updated).every(([field, value]) => current[field] === value)) return publicSettings(current);
  updated.revision = current.revision + 1;
  await chrome.storage.local.set(updated);
  for (const job of active.values()) abortJob(job, "changed");
  void notifyTabs(updated.revision).catch(() => {});
  return publicSettings({...current, ...updated});
}

function changeConfig(message) {
  // Revision increments and key/provider changes are one write even with two settings tabs.
  const result = configurationWrite.then(() => applyConfig(message));
  configurationWrite = result.catch(() => {});
  return result;
}

function safeBatch(segments, limit) {
  if (!Array.isArray(segments) || !segments.length || segments.length > limit) return false;
  const ids = new Set();
  let length = 0;
  for (const segment of segments) {
    if (typeof segment?.id !== "string" || !segment.id.length || segment.id.length > 128 ||
        ids.has(segment.id) || !Array.isArray(segment.texts) || !segment.texts.length) return false;
    ids.add(segment.id);
    for (const text of segment.texts) {
      if (typeof text !== "string" || !text.trim()) return false;
      length += text.length;
      if (length > 2000) return false;
    }
  }
  return true;
}

async function simulate(segments) {
  // Leave the mock response in flight so the page can demonstrate dropping a late result.
  await new Promise(resolve => setTimeout(resolve, batchDelayMs));
  const results = [];
  for (const segment of segments) {
    const texts = segment.texts.map(text => phrases.get(text.trim()));
    if (texts.every(text => text !== undefined)) results.push({id: segment.id, texts});
  }
  return {segments: results};
}

function abortJob(job, reason) {
  if (job.controller.signal.aborted) return;
  job.reason = reason;
  job.controller.abort();
}

async function perform(job, message) {
  await configurationWrite;
  const config = await readConfig();
  if (job.reason) return {error: job.reason};
  if (message.provider !== config.provider || message.revision !== config.revision) return {error: "changed"};
  if (config.provider === "demo") return simulate(message.segments);
  if (!config.apiKey) return {error: "missing-key"};
  const timeout = setTimeout(() => abortJob(job, "timeout"), timeBudgetMs);
  try {
    const result = await requestDeepSeek(message.segments, config.apiKey, job.controller.signal);
    return job.reason ? {error: job.reason} : result;
  } finally {
    clearTimeout(timeout);
  }
}

function retire(scope, runId) {
  // A cancel and its translate can arrive on separate extension message ports.
  const now = Date.now();
  for (const [id, expires] of retired) if (expires <= now) retired.delete(id);
  retired.set(JSON.stringify([scope, runId]), now + timeBudgetMs);
}

function startTranslation(scope, message) {
  if (typeof message.runId !== "string" || !message.runId.length || message.runId.length > 128 ||
      !Number.isSafeInteger(message.revision) || !["demo", "deepseek"].includes(message.provider)) {
    return {error: "config"};
  }
  if (retired.get(JSON.stringify([scope, message.runId])) > Date.now()) return {error: "cancelled"};
  if (!safeBatch(message.segments, message.provider === "demo" ? 2 : 8)) return {error: "format"};
  const existing = active.get(scope);
  if (existing && message.revision < existing.revision) return {error: "changed"};
  if (existing?.runId === message.runId) {
    if (JSON.stringify(existing.segments) !== JSON.stringify(message.segments)) return {error: "config"};
    return existing.promise;
  }
  if (existing) {
    retire(scope, existing.runId);
    abortJob(existing, "cancelled");
  }
  const job = {runId: message.runId, revision: message.revision, segments: message.segments, controller: new AbortController()};
  active.set(scope, job);
  job.promise = perform(job, message).finally(() => {
    if (active.get(scope) === job) active.delete(scope);
  });
  return job.promise;
}

async function handle(message, sender) {
  const topPage = sender.frameId === 0 && sender.tab?.id != null && /^https?:\/\//.test(sender.url || "");
  const scope = JSON.stringify([sender.tab?.id, sender.documentId ?? sender.url]);
  switch (message.type) {
    case "getSettings":
      await configurationWrite;
      return publicSettings(await readConfig());
    case "setEnabled": case "saveKey": case "clearKey": case "setIncludeInterface":
      if (sender.url === chrome.runtime.getURL("options.html")) return changeConfig(message);
      break;
    case "setPreferred":
      if (!topPage || !["bilingual", "chinese"].includes(message.mode)) break;
      await protectedStorage;
      await chrome.storage.local.set({preferred: message.mode});
      return publicSettings(await readConfig());
    case "openSettings":
      await chrome.runtime.openOptionsPage();
      return {ok: true};
    case "translate":
      if (topPage) return startTranslation(scope, message);
      break;
    case "cancel": {
      if (!topPage || typeof message.runId !== "string" || message.runId.length > 128) break;
      retire(scope, message.runId);
      const job = active.get(scope);
      if (job && job.runId === message.runId) abortJob(job, "cancelled");
      return {ok: true};
    }
  }
  return {error: "config"};
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message.type !== "string") return;
  handle(message, sender).then(respond, () => respond({error: "config"}));
  return true;
});
