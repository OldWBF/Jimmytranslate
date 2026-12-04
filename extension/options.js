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
}

function describe() {
  if (settings.provider === 'demo') return '本地演示已启用。';
  return '';
}

async function update(message) {
  if (busy) return;
  busy = true;
  render();
  try {
    const next = await chrome.runtime.sendMessage(message);
    if (!next || next.error || typeof next.provider !== 'string') {
      throw new Error('settings');
    }
    settings = next;
    feedback.textContent = message.type === 'setIncludeInterface' ? '翻译范围已保存，回到网页点「译」即可应用。' : describe();
  } catch {
    feedback.textContent = '无法读取或保存设置。请刷新设置页后重试。';
  } finally {
    busy = false;
    render();
  }
}

includeInterface.addEventListener('change', () => update({type: 'setIncludeInterface', enabled: includeInterface.checked}));
demo.addEventListener('change', () => update({type: 'setEnabled', enabled: demo.checked}));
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
document.addEventListener('modelSaved', () => void update({type: 'getSettings'}));
void update({type: 'getSettings'});
