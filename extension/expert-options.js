(() => {
  const form = document.querySelector('#expert-form');
  const profile = document.querySelector('#expert-profile');
  const name = document.querySelector('#expert-name');
  const base = document.querySelector('#expert-base');
  const glossary = document.querySelector('#expert-glossary');
  const style = document.querySelector('#expert-style');
  const remove = document.querySelector('#delete-expert');
  const save = form.querySelector('button[type=submit]');
  const feedback = document.querySelector('#expert-feedback');
  let experts;

  function fill(id) {
    const entry = experts.custom.find(item => item.id === id);
    profile.value = entry?.id ?? '';
    name.value = entry?.name ?? '';
    base.value = entry?.base ?? 'general';
    glossary.value = entry?.glossary ?? '';
    style.value = entry?.style ?? '';
    remove.hidden = !entry;
  }

  async function load(id) {
    const next = await chrome.runtime.sendMessage({type:'getExperts'});
    if (!next?.builtins) throw new Error('experts');
    experts = next;
    profile.replaceChildren(new Option('新建专家', ''), ...next.custom.map(entry => new Option(entry.name, entry.id)));
    base.replaceChildren(...next.builtins.map(entry => new Option(entry.name, entry.id)));
    fill(id ?? next.id);
  }

  function enable(enabled) {
    for (const control of [profile, name, base, glossary, style, remove, save]) control.disabled = !enabled;
  }

  async function write(message) {
    enable(false);
    try {
      const result = await chrome.runtime.sendMessage(message);
      if (result?.error || !result?.expertId) throw new Error('experts');
      const deleted = message.type === 'deleteExpert';
      await load(deleted ? '' : result.expertId);
      feedback.textContent = deleted ? '已删除专家。' : '已保存并选用专家。回到网页点「译」应用。';
    } catch {
      feedback.textContent = '无法保存更改。请检查每行术语格式，最多可保存 20 个专家，每个最多 100 条术语。';
    } finally {
      enable(true);
    }
  }

  profile.addEventListener('change', () => fill(profile.value));
  form.addEventListener('submit', event => {
    event.preventDefault();
    void write({
      type:'saveExpert', id:profile.value,
      draft:{name:name.value, base:base.value, glossary:glossary.value, style:style.value},
    });
  });
  remove.addEventListener('click', () => {
    if (profile.value && window.confirm('删除当前自定义专家？')) {
      void write({type:'deleteExpert', id:profile.value});
    }
  });
  enable(false);
  void load().then(() => enable(true), () => {feedback.textContent = '无法读取专家设置。';});
})();
