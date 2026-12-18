importScripts("model-profiles.js", "expert-glossaries.js", "expert-terms.js", "deepseek.js");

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
    enabled: false, provider: null, preferred: "bilingual", apiKey: null, includeInterface: false, expertId: "general", customExperts: [], modelProfiles: null, activeModelId: "legacy", revision: 0
  });
  // Versions before 0.2 kept only an enabled switch for the local demo.
  return {...stored, provider: stored.provider ?? (stored.enabled ? "demo" : "deepseek")};
}

function publicSettings(config) {
  const profile = activeModel(config);
  const hasKey = Boolean(profile?.key);
  return {
    enabled: config.provider === "demo" || hasKey,
    preferred: config.preferred, provider: config.provider === "demo" ? "demo" : profile?.provider ?? "deepseek", hasKey,
    includeInterface: config.includeInterface === true, expertId: config.expertId, revision: config.revision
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
    case "saveModel": {
      const profile = readModelDraft(message.draft, message.id, current);
      if (profile.error) return profile;
      if (!(await hasModelPermission(profile))) return {error:"permission"};
      const profiles = modelProfiles(current);
      if (!message.id && profiles.length >= 30) return {error:"model"};
      const modelProfilesUpdate = message.id ? profiles.map(entry => entry.id === profile.id ? profile : entry) :
        [...profiles.filter(entry => entry.id !== "legacy" || entry.key), profile];
      updated = {modelProfiles:modelProfilesUpdate, activeModelId:profile.id, apiKey:null, provider:"deepseek", enabled:false};
      break;
    }
    case "deleteModel": {
      const profiles = modelProfiles(current);
      if (!profiles.some(profile => profile.id === message.id)) return {error:"model"};
      const remaining = profiles.filter(profile => profile.id !== message.id);
      updated = {modelProfiles:remaining, apiKey:null};
      if (current.activeModelId === message.id) updated.activeModelId = remaining[0]?.id ?? null;
      break;
    }
    case "setModel": {
      const profile = modelProfiles(current).find(entry => entry.id === message.id);
      if (!profile) return {error:"model"};
      updated = {activeModelId:profile.id, provider:"deepseek", enabled:false};
      break;
    }
    case "setExpert":
      if (typeof message.id !== "string" ||
          !(Object.hasOwn(expertNames, message.id) || current.customExperts.some(expert => expert.id === message.id))) {
        return {error: "expert"};
      }
      updated = {expertId: message.id};
      break;
    case "saveExpert": {
      const draft = readExpertDraft(message.draft);
      const existing = current.customExperts.find(expert => expert.id === message.id);
      if (!draft || (message.id && !existing) || (!existing && current.customExperts.length >= maxCustomExperts)) {
        return {error: "expert"};
      }
      const expert = {...draft, id: existing?.id ?? ("custom-" + (current.revision + 1))};
      const customExperts = existing ? current.customExperts.map(item => item.id === expert.id ? expert : item) :
        [...current.customExperts, expert];
      updated = {customExperts, expertId: expert.id};
      break;
    }
    case "deleteExpert": {
      if (!current.customExperts.some(expert => expert.id === message.id)) return {error:"expert"};
      updated = {customExperts:current.customExperts.filter(expert => expert.id !== message.id)};
      if (current.expertId === message.id) updated.expertId = "general";
      break;
    }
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
  const modelChange = ["saveModel","deleteModel","setModel"].includes(message.type);
  const describe = modelChange ? publicModels : publicSettings;
  if (Object.entries(updated).every(([field, value]) => current[field] === value)) return describe(current);
  updated.revision = current.revision + 1;
  await chrome.storage.local.set(updated);
  for (const job of active.values()) abortJob(job, "changed");
  void notifyTabs(updated.revision).catch(() => {});
  return describe({...current, ...updated});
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
  if (message.provider !== publicSettings(config).provider || message.revision !== config.revision) return {error: "changed"};
  if (config.provider === "demo") return simulate(message.segments);
  const profile = activeModel(config);
  if (!profile?.key) return {error:"missing-key"};
  if (!(await hasModelPermission(profile))) return {error:"permission"};
  if (job.reason) return {error:job.reason};
  const timeout = setTimeout(() => abortJob(job, "timeout"), timeBudgetMs);
  try {
    const result = await requestTranslation(message.segments, profile, job.controller.signal, selectExpert(config), message.context);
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
      !Number.isSafeInteger(message.revision) || !(message.provider === "demo" || Object.hasOwn(modelCatalog, message.provider))) {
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

async function testModel(message) {
  await configurationWrite;
  const profile = readModelDraft(message.draft, message.id, await readConfig());
  if (profile.error) return profile;
  if (!(await hasModelPermission(profile))) return {error:"permission"};
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeBudgetMs);
  try {
    const result = await requestTranslation([{id:"probe",texts:["The connection is working."]}], profile,
      controller.signal, {id:"general", entries:[],style:""});
    if (controller.signal.aborted) return {error:"timeout"};
    return result.error ? result : {ok:true};
  } finally {
    clearTimeout(timeout);
  }
}

async function floatingBallPreference(message, senderUrl) {
  await protectedStorage;
  const site = new URL(senderUrl).origin;
  const positionKey = "floatingBallPosition:" + site;
  const visibleKey = "floatingBallVisible:" + site;
  if (message.type === "getFloatingBall") {
    const saved = await chrome.storage.local.get([positionKey, visibleKey]);
    return {position:saved[positionKey] ?? null, visible:saved[visibleKey] !== false};
  }
  if (typeof message.visible === "boolean") {
    await chrome.storage.local.set({[visibleKey]:message.visible});
    return {ok:true};
  }
  const {x, y} = message.position ?? {};
  if ([x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 100000)) {
    await chrome.storage.local.set({[positionKey]:{x,y}});
    return {ok:true};
  }
  return {error:"config"};
}

async function handle(message, sender) {
  const topPage = sender.frameId === 0 && sender.tab?.id != null && /^https?:\/\//.test(sender.url || "");
  const scope = JSON.stringify([sender.tab?.id, sender.documentId ?? sender.url]);
  const isOptions = sender.url === chrome.runtime.getURL("options.html");
  const isPopup = sender.url === chrome.runtime.getURL("popup.html");
  switch (message.type) {
    case "getFloatingBall": case "setFloatingBall":
      if (topPage) return floatingBallPreference(message, sender.url);
      break;
    case "getSettings":
      await configurationWrite;
      return publicSettings(await readConfig());
    case "getModels":
      if (isOptions || isPopup) {
        await configurationWrite;
        return publicModels(await readConfig());
      }
      break;
    case "setModel":
      if (isOptions || isPopup) return changeConfig(message);
      break;
    case "saveModel": case "deleteModel":
      if (isOptions) return changeConfig(message);
      break;
    case "testModel":
      if (isOptions) return testModel(message);
      break;
    case "getExperts": {
      const editing = sender.url === chrome.runtime.getURL("options.html");
      if (!editing && sender.url !== chrome.runtime.getURL("popup.html")) break;
      await configurationWrite;
      const config = await readConfig();
      const builtins = Object.entries(expertNames).map(([id,name]) => ({id,name}));
      const custom = config.customExperts.map(({id,name,base,glossary,style}) =>
        editing ? {id,name,base,glossary,style} : {id,name});
      return {id:config.expertId, builtins, custom};
    }
    case "setExpert":
      if (sender.url === chrome.runtime.getURL("options.html") ||
          sender.url === chrome.runtime.getURL("popup.html")) return changeConfig(message);
      break;
    case "saveExpert": case "deleteExpert":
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
