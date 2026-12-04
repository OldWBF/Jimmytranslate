const modelCatalog = {
  openai: {
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    models: [
      {id:"gpt-5.4-mini", name:"GPT-5.4 mini"},
      {id:"gpt-6.2-sol", name:"GPT-6.2 Sol"},
      {id:"gpt-6.2-astra", name:"GPT-6.2 Astra"}
    ]
  },
  deepseek: {
    name:"DeepSeek",
    baseUrl:"https://api.deepseek.com",
    models:[{id:"deepseek-flash", name:"V4.1 Flash"}, {id:"deepseek-v4-pro", name:"V4 Pro"}]
  },
  glm: {
    name:"智谱 GLM",
    baseUrl:"https://open.bigmodel.cn/api/paas/v4",
    models:[{id:"glm-5.3-flash", name:"GLM-5.3 Flash"}, {id:"glm-5.3", name:"GLM-5.3"}, {id:"glm-5.4", name:"GLM-5.4"}]
  }
};

function modelProfiles(config) {
  if (config.modelProfiles !== null) return config.modelProfiles;
  return [{id:"legacy", name:"DeepSeek", provider:"deepseek", baseUrl:modelCatalog.deepseek.baseUrl,
    model:"deepseek-flash", key:config.apiKey}];
}

function activeModel(config) {
  return modelProfiles(config).find(profile => profile.id === config.activeModelId);
}

function publicModels(config) {
  const profiles = modelProfiles(config).map(({id, name, provider, baseUrl, model, key}) =>
    ({id, name, provider, baseUrl, model, hasKey:Boolean(key)}));
  return {activeId:activeModel(config)?.id ?? null, profiles, catalog:modelCatalog, demo:config.provider === "demo"};
}

function readModelDraft(draft, id, config) {
  const {name, provider, baseUrl, model, key} = draft ?? {};
  if (!Object.hasOwn(modelCatalog, provider) ||
      typeof name !== "string" || !name.trim() || name.trim().length > 64 ||
      typeof model !== "string" || !/^[^\s\u0000-\u001f]{1,160}$/.test(model.trim()) ||
      typeof baseUrl !== "string" || baseUrl.length > 1024 || typeof key !== "string") {
    return {error:"model"};
  }
  let url;
  try { url = new URL(baseUrl.trim()); }
  catch { return {error:"model"}; }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return {error:"model"};
  const existing = modelProfiles(config).find(profile => profile.id === id);
  if (id && !existing) return {error:"model"};

  const retainKey = existing?.provider === provider && new URL(existing.baseUrl).origin === url.origin;
  const credential = key.trim() || (retainKey ? existing.key : "");
  if (!credential) return {error:"missing-key"};
  if (!/^[\x21-\x7e]{1,512}$/.test(credential)) return {error:"model"};
  const path = url.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  return {id:existing?.id ?? ("model-" + (config.revision + 1)), name:name.trim(), provider,
    baseUrl:url.origin + path, model:model.trim(), key:credential};
}

function hasModelPermission(profile) {
  const {hostname} = new URL(profile.baseUrl);
  return chrome.permissions.contains({origins:["https://" + hostname + "/*"]});
}
