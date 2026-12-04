const form = document.querySelector('#key-form');
const input = document.querySelector('#api-key');
const save = document.querySelector('#save-key');
const clear = document.querySelector('#clear-key');
const demo = document.querySelector('#enabled');
const includeInterface = document.querySelector('#include-interface');
const feedback = document.querySelector('#feedback');
let settings;
let busy = false;

function render() {
  if (!busy) {
    demo.checked = settings?.provider === 'demo';
    includeInterface.checked = settings?.includeInterface === true;
  }
  includeInterface.disabled = busy || !settings;
  demo.disabled = busy || !settings;
  input.disabled = busy || !settings;
  save.disabled = busy || !settings;
  clear.disabled = busy || !settings;
  clear.hidden = !settings?.hasKey;
  input.placeholder = settings?.hasKey ? '输入新 Key 可替换当前凭据' : '输入你的 DeepSeek API Key';
}

function describe() {
  if (settings.provider === 'demo') return '本地演示已启用。';
  return settings.hasKey ? '已保存 Key。回到英文网页，点击「译」开始使用 DeepSeek。' : '尚未配置 Key。保存后即可翻译英文网页。';
}

async function update(message) {
  if (busy) return;
  busy = true;
  render();
  try {
    const next = await chrome.runtime.sendMessage(message);
    if (!next || next.error || !['deepseek', 'demo'].includes(next.provider)) {
      throw new Error('settings');
    }
    settings = next;
    if (message.type === 'saveKey' || message.type === 'clearKey') input.value = '';
    feedback.textContent = message.type === 'setIncludeInterface' ? '翻译范围已保存，回到网页点「译」即可应用。' : describe();
  } catch {
    feedback.textContent = '无法读取或保存设置。请确认 Key 格式，或刷新设置页后重试。';
  } finally {
    busy = false;
    render();
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  const key = input.value.trim();
  if (!key || /\s/.test(key)) {
    input.setCustomValidity('请输入完整的 API Key，Key 中不能包含空格。');
    input.reportValidity();
    return;
  }
  void update({type: 'saveKey', key});
});
input.addEventListener('input', () => input.setCustomValidity(''));
includeInterface.addEventListener('change', () => update({type: 'setIncludeInterface', enabled: includeInterface.checked}));
demo.addEventListener('change', () => update({type: 'setEnabled', enabled: demo.checked}));
clear.addEventListener('click', () => update({type: 'clearKey'}));
window.addEventListener('focus', async () => {
  if (!settings || busy) return;
  const previous = settings;
  try {
    const next = await chrome.runtime.sendMessage({type: 'getSettings'});
    if (busy || settings !== previous || !next || next.error || next.revision === previous.revision) return;
    settings = next;
    render();
    feedback.textContent = describe();
  } catch { /* The extension may have been reloaded while this tab was open. */ }
});
void update({type: 'getSettings'});
