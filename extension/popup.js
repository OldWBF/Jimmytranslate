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
}

function unavailable() {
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
