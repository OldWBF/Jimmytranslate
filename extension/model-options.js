(() => {
  const form = document.querySelector('#model-form');
  const fields = document.querySelector('#model-fields');
  const profile = document.querySelector('#model-profile');
  const name = document.querySelector('#model-name');
  const provider = document.querySelector('#model-provider');
  const baseUrl = document.querySelector('#model-base-url');
  const host = document.querySelector('#model-host');
  const preset = document.querySelector('#model-preset');
  const model = document.querySelector('#model-id');
  const key = document.querySelector('#api-key');
  const keyNote = document.querySelector('#key-note');
  const remove = document.querySelector('#delete-model');
  const feedback = document.querySelector('#model-feedback');
  let config;
  let destinationOrigin;

  const messages = {
    permission: '未授权访问此服务地址。',
    auth: 'API Key 无效，或当前账号没有访问权限。',
    balance: '服务账号余额不足。',
    config: '请检查 Base URL 和模型 ID，确认服务接口兼容。',
    model: '请检查配置名称、Base URL、模型 ID 和 API Key。',
    network: '连接服务失败，请检查网络和 Base URL。',
    timeout: '服务请求超时，请稍后重试。',
    format: '服务返回的内容无法解析成译文，请检查模型和接口。',
    service: '服务暂时不可用，请稍后重试。',
    'rate-limit': '服务请求过于频繁，请稍后重试。',
    'missing-key': '请填写该服务地址对应的 API Key。',
  };

  function parseBaseUrl(value) {
    try {
      const url = new URL(value.trim());
      return url.protocol === 'https:' && url.hostname && !url.username && !url.password &&
        !url.search && !url.hash ? url : null;
    } catch {
      return null;
    }
  }

  function currentProfile() {
    return config.profiles.find(item => item.id === profile.value);
  }

  function showDestination() {
    const url = parseBaseUrl(baseUrl.value);
    const origin = url?.origin;
    if (origin !== destinationOrigin) key.value = '';
    destinationOrigin = origin;
    const current = currentProfile();
    const retainKey = url && current?.hasKey && current.provider === provider.value &&
      parseBaseUrl(current.baseUrl)?.origin === url.origin;
    const valid = !baseUrl.value || Boolean(url);
    baseUrl.setCustomValidity(valid ? '' : '请输入不带账号、查询参数或片段的 HTTPS 地址。');
    host.textContent = url ? url.host : '尚未填写有效的地址';
    key.required = !retainKey;
    key.placeholder = retainKey ? '已保存，留空保留现有 Key' : '填入该服务地址对应的 API Key';
    keyNote.textContent = retainKey ? '如需更换 Key，可直接填入新的 Key。' : '使用对应服务商签发的 API Key。';
  }

  function renderPresets() {
    const choices = config.catalog[provider.value].models;
    preset.replaceChildren(new Option('手动填写模型 ID', ''), ...choices.map(item =>
      new Option(item.name, item.id)
    ));
    preset.value = choices.some(item => item.id === model.value) ? model.value : '';
  }

  function fill(id) {
    const current = config.profiles.find(item => item.id === id);
    profile.value = current?.id ?? '';
    provider.value = current?.provider ?? 'deepseek';
    const defaults = config.catalog[provider.value];
    name.value = current?.name ?? '';
    baseUrl.value = current?.baseUrl ?? defaults.baseUrl;
    model.value = current?.model ?? defaults.models[0]?.id ?? '';
    key.value = '';
    key.setCustomValidity('');
    remove.hidden = !current;
    renderPresets();
    showDestination();
  }

  function render(next, selected = next.activeId) {
    config = next;
    profile.replaceChildren(new Option('添加模型', ''), ...next.profiles.map(item => {
      const suffix = item.id === next.activeId ? '（当前使用）' : '';
      return new Option(item.name + suffix, item.id);
    }));
    provider.replaceChildren(...Object.entries(next.catalog).map(([id, entry]) => new Option(entry.name, id)));
    fill(selected);
  }

  async function submit(type) {
    if (fields.disabled || !form.reportValidity()) return;
    const url = parseBaseUrl(baseUrl.value);
    if (!url) return;
    const id = profile.value;
    const draft = {name:name.value, provider:provider.value, baseUrl:baseUrl.value, model:model.value, key:key.value.trim()};
    fields.disabled = true;
    feedback.textContent = type === 'testModel' ? '正在测试连接…' : '正在保存模型配置…';
    try {
      // Chrome requires permissions.request to run within the click's user gesture.
      const granted = await chrome.permissions.request({origins:['https://' + url.hostname + '/*']});
      if (!granted) {
        feedback.textContent = messages.permission;
        return;
      }
      const result = await chrome.runtime.sendMessage({type, id, draft});
      if (result?.error) {
        feedback.textContent = messages[result.error] ?? messages.config;
        return;
      }
      if (type === 'testModel' && result?.ok) {
        feedback.textContent = '连接成功，模型返回了有效的示例译文。';
      } else if (type === 'saveModel' && result?.profiles) {
        render(result);
        feedback.textContent = '模型配置已保存并启用。';
        document.dispatchEvent(new Event('modelSaved'));
      } else {
        feedback.textContent = '服务状态未知，请稍后重试。';
      }
    } catch {
      feedback.textContent = '无法完成请求。请检查扩展的服务地址访问权限后重试。';
    } finally {
      fields.disabled = false;
    }
  }

  profile.addEventListener('change', () => {
    fill(profile.value);
    feedback.textContent = '';
  });
  provider.addEventListener('change', () => {
    const defaults = config.catalog[provider.value];
    baseUrl.value = defaults.baseUrl;
    model.value = defaults.models[0]?.id ?? '';
    key.value = '';
    renderPresets();
    showDestination();
    feedback.textContent = '';
  });
  form.addEventListener('input', () => { feedback.textContent = ''; });
  baseUrl.addEventListener('input', showDestination);
  model.addEventListener('input', renderPresets);
  preset.addEventListener('change', () => {
    feedback.textContent = '';
    if (preset.value) model.value = preset.value;
    else model.focus();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    void submit('saveModel');
  });
  document.querySelector('#test-model').addEventListener('click', () => void submit('testModel'));
  remove.addEventListener('click', async () => {
    const id = profile.value;
    if (!id || !window.confirm('删除此模型配置和保存的 API Key？')) return;
    fields.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({type:'deleteModel', id});
      if (!result?.profiles) throw new Error('model');
      render(result);
      feedback.textContent = '已删除模型配置。';
      document.dispatchEvent(new Event('modelSaved'));
    } catch {
      feedback.textContent = '无法删除模型配置，请刷新设置页后重试。';
    } finally {
      fields.disabled = false;
    }
  });

  chrome.runtime.sendMessage({type:'getModels'}).then(next => {
    if (!next?.profiles || !next.catalog) throw new Error('models');
    render(next);
    fields.disabled = false;
  }).catch(() => {feedback.textContent = '无法读取模型配置，请刷新设置页后重试。';});
})();
