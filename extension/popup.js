const floatingToggle = document.querySelector("#show-floating-ball");
const modes = document.querySelector("#modes");
const requests = document.querySelector("#requests");
const feedback = document.querySelector("#feedback");
let tabId;
let revision = 0;
let changing = false;
let timer;

function render(state) {
  const selected = [...modes.elements].find(input => input.value === state?.mode);
  if (!selected || !Number.isInteger(state.requests)) throw new Error("unavailable");
  selected.checked = true;
  document.querySelector('#request-label').textContent = state.provider === 'demo' ? '本页模拟批次' : '本页翻译批次';
  requests.textContent = String(state.requests);
  const status = typeof state.status === "string" ? state.status : "";
  if (feedback.textContent !== status) feedback.textContent = status;
  modes.disabled = false;
  floatingToggle.disabled = typeof state.floatingVisible !== "boolean";
  floatingToggle.checked = state.floatingVisible === true;
}

function unavailable() {
  floatingToggle.disabled = true;
  modes.disabled = true;
  requests.textContent = "—";
  feedback.textContent = "此页无法使用翻译。请打开普通网页，检查站点权限并刷新页面。";
}

async function refresh() {
  const snapshot = revision;
  try {
    const state = await chrome.tabs.sendMessage(tabId, { type: "pageState" });
    if (snapshot === revision && !changing) render(state);
  } catch {
    if (snapshot === revision && !changing) unavailable();
  }
}

modes.addEventListener("change", async event => {
  revision++;
  changing = true;
  modes.disabled = true;
  try {
    const state = await chrome.tabs.sendMessage(tabId, { type: "setMode", mode: event.target.value });
    render(state);
  } catch {
    unavailable();
  } finally {
    changing = false;
  }
});

floatingToggle.addEventListener("change", async () => {
  revision++;
  changing = true;
  floatingToggle.disabled = true;
  try {
    const state = await chrome.tabs.sendMessage(tabId, {type:"setFloatingVisibility", visible:floatingToggle.checked});
    render(state);
    if (state.floatingSaveFailed) feedback.textContent = "已在当前页应用，网站偏好未保存。";
  } catch {
    unavailable();
  } finally {
    changing = false;
  }
});

document.querySelector("#settings").addEventListener("click", () => chrome.runtime.openOptionsPage());

async function open() {
  try {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (active?.id == null) throw new Error("unavailable");
    tabId = active.id;
    await refresh();
    if (!modes.disabled) timer = setInterval(refresh, 450);
  } catch {
    unavailable();
  }
}

window.addEventListener("pagehide", () => clearInterval(timer));
open();

const expertSelect = document.querySelector('#expert');
const expertStatus = document.querySelector('#expert-status');

async function loadExperts() {
  const experts = await chrome.runtime.sendMessage({type:'getExperts'});
  if (!experts?.builtins) throw new Error('experts');
  expertSelect.replaceChildren(...[...experts.builtins, ...experts.custom].map(({id, name}) => new Option(name, id)));
  expertSelect.value = experts.id;
  expertSelect.disabled = false;
}

expertSelect.addEventListener('change', async () => {
  expertSelect.disabled = true;
  try {
    const settings = await chrome.runtime.sendMessage({type:'setExpert', id:expertSelect.value});
    if (settings?.error || !settings?.expertId) throw new Error('expert');
    expertStatus.textContent = settings.provider === 'demo' ? '已保存。使用在线模型翻译时应用。' : '已切换。回到网页点「译」应用。';
  } catch {
    expertStatus.textContent = '无法切换专家，请重开菜单后重试。';
    await loadExperts().catch(() => {});
  } finally {
    expertSelect.disabled = false;
  }
});
void loadExperts().catch(() => {expertStatus.textContent = '无法读取专家设置。';});

const modelSelect = document.querySelector('#translation-model');
const modelStatus = document.querySelector('#model-status');

function renderModels(config) {
  if (!config?.profiles) throw new Error('models');
  const selection = config.profiles.map(({id, name, model, baseUrl, hasKey}) => {
    const option = new Option(name, id);
    option.title = model + ' · ' + new URL(baseUrl).host;
    option.disabled = !hasKey;
    return option;
  });
  const active = config.profiles.find(item => item.id === config.activeId);
  if (!active?.hasKey) {
    const placeholder = new Option('请在设置中配置模型', '');
    placeholder.disabled = true;
    selection.unshift(placeholder);
  }
  modelSelect.replaceChildren(...selection);
  modelSelect.value = active?.hasKey ? active.id : '';
  modelSelect.disabled = !config.profiles.some(item => item.hasKey);
}

async function loadModels() {
  renderModels(await chrome.runtime.sendMessage({type:'getModels'}));
}

modelSelect.addEventListener('change', async () => {
  modelSelect.disabled = true;
  try {
    const config = await chrome.runtime.sendMessage({type:'setModel', id:modelSelect.value});
    renderModels(config);
    modelStatus.textContent = '已切换模型。回到网页点「译」应用。';
  } catch {
    modelStatus.textContent = '无法切换模型，请在设置中检查模型配置。';
    await loadModels().catch(() => {});
  }
});
void loadModels().catch(() => {modelStatus.textContent = '无法读取模型配置。';});
