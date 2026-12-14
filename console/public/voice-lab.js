(() => {
  const get = id => document.getElementById(id);
  const engine = get('voice-engine'), reference = get('voice-reference');
  const language = get('voice-language'), text = get('voice-text'), style = get('voice-style');
  const speed = get('voice-preview-speed');
  const styleChoices = new Map(), speedChoices = new Map();
  const makeDefault = get('voice-default'), refresh = get('voice-lab-refresh');
  const preview = get('voice-preview'), player = get('audio-preview'), feedback = get('voice-result');
  const languageNames = {auto:'自动（通常中文）', zh:'中文', ja:'日语', en:'英语'};
  const examples = {auto:text.defaultValue, zh:text.defaultValue, ja:'こんにちは。少し一緒に歩きませんか？', en:'Hey, would you like to go for a walk with me?'};
  const referenceChoices = new Map();
  let state = {engines:[], defaultEngine:null};
  let temporaryEngine = '', preferredLanguage = 'auto', usingExample = true, busy = false, audioUrl = '';

  function selected() {
    return state.engines.find(item => item.available && item.id === engine.value);
  }

  function options(select, items, choice, emptyLabel) {
    const nodes = items.map(item => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.label;
      option.disabled = item.available === false;
      return option;
    });
    if (!choice) {
      const empty = document.createElement('option');
      empty.value = '';
      empty.textContent = emptyLabel;
      nodes.unshift(empty);
    }
    select.replaceChildren(...nodes);
    select.value = choice;
  }

  const discard = get('voice-discard');
  function clearRecording() {
    if (audioUrl) {
      player.pause();
      player.removeAttribute('src');
      player.load();
      player.classList.add('hidden');
      URL.revokeObjectURL(audioUrl);
      audioUrl = '';
    }
    feedback.hidden = true;
    feedback.textContent = '';
  }

  function buttons() {
    const item = selected();
    const ref = item?.references.find(row => row.id === reference.value);
    get('voice-trial-state').textContent = item ? item.label + ' · ' + (ref?.label || '请选择参考音') : '暂无可用引擎';
    discard.disabled = busy || !(temporaryEngine || referenceChoices.size || styleChoices.size || speedChoices.size ||
      preferredLanguage !== 'auto' || !usingExample || audioUrl);
    text.readOnly = busy;
    engine.disabled = busy;
    reference.disabled = busy || !item;
    language.disabled = busy || !item;
    style.disabled = busy || !item || (item.id === 'gpt-sovits' && reference.value !== 'profile');
    speed.disabled = busy || !item;
    refresh.disabled = busy;
    const alreadySaved = state.sharedDefault && item?.id === state.chatEngine && reference.value === state.chatReference;
    makeDefault.disabled = busy || !item || !reference.value || alreadySaved;
    get('voice-apply-hint').textContent = item && ref && !alreadySaved
      ? '确认后 QQ 将使用 ' + item.label + ' · ' + ref.label : '';
    preview.disabled = busy || !item || !reference.value || !language.value || !text.value.trim();
  }

  function tuningFields() {
    const item = selected();
    const adjustable = item && (item.id !== 'gpt-sovits' || reference.value === 'profile');
    get('voice-style-field').hidden = !adjustable;
    get('voice-preview-speed-field').hidden = !item;
    const note = get('voice-preview-style-hint');
    note.hidden = !item;
    note.textContent = ({
      'gpt-sovits': adjustable ? '选择已配置的语气档。试听改动仅用于这一次。' : '已选固定参考音，可调整这次的语速。',
      cosyvoice3:'可按参考音原样朗读，或试一种语气。实际表现受模型和台词影响。',
      indextts25:'可按参考音原样朗读，或用引擎的情绪控制试一种语气。'
    })[item?.id] ?? '';
    style.value = styleChoices.get(item?.id) ?? (item?.id === 'gpt-sovits' ? 'warm' : 'reference');
    speed.value = speedChoices.get(item?.id) ?? state.speeds?.[item?.id] ?? 1;
    get('voice-preview-speed-value').textContent = Number(speed.value).toFixed(2)+'×';
  }

  function fields(restoreChat = false) {
    const item = selected();
    const refs = item?.references ?? [];
    const ref = restoreChat && item?.id === state.chatEngine ? state.chatReference : referenceChoices.get(item?.id) ?? (item?.id === state.defaultEngine ? state.defaultReference : '');
    options(reference, refs, (refs.find(row => row.id === ref) ?? refs[0])?.id ?? '', '暂无参考音');
    const supported = item ? ['auto', ...item.languages.filter(code => code !== 'auto' && Object.hasOwn(languageNames, code))] : [];
    const active = supported.includes(preferredLanguage) ? preferredLanguage : supported[0] ?? '';
    options(language, supported.map(code => ({id:code, label:languageNames[code]})), active, '暂无可用语言');
    tuningFields();
    if (usingExample && active) text.value = examples[active];
    text.lang = active === 'auto' || !active ? '' : active;
    if (window.voiceLab) window.voiceLab.showReference?.();
    buttons();
  }

  function render(snapshot, restoreChat = false) {
    state = snapshot;
    const available = state.engines.filter(item => item.available);
    const saved = available.find(item => item.id === state.defaultEngine);
    const current = available.find(item => item.id === (restoreChat ? state.chatEngine : temporaryEngine)) ?? saved ?? available[0];
    options(engine, state.engines, current?.id ?? '', '尚未接入试听引擎');
    const chat = state.engines.find(row => row.id === state.chatEngine);
    const chatRef = chat?.references.find(row => row.id === state.chatReference)?.label;
    for(const group of document.querySelectorAll('[data-voice-chat-engine]'))
      group.hidden=group.dataset.voiceChatEngine!==chat?.id;
    get('voice-chat-settings-hint').hidden=!chat;
    get('continuity-voice-settings').hidden=chat?.id!=='gpt-sovits';
    get('voice-default-state').textContent = chat
      ? [chat.label, chatRef, chat.available ? '' : '暂不可用'].filter(Boolean).join(' · ')
      : state.savedEngine ? '默认声音暂不可用，请检查引擎和参考音' : '尚未接入聊天引擎';
    const reasons = available.length ? [] : ['在下方接入任意一种语音引擎后即可试听。'];
    const unavailable = get('voice-unavailable');
    unavailable.hidden = !reasons.length;
    unavailable.textContent = reasons.join('\n');
    fields(restoreChat);
  }

  async function load() {
    if (busy) return;
    busy = true;
    buttons();
    try {
      clearRecording();
      render(await json('voice-lab'));
    } catch (error) {
      render({engines:[], defaultEngine:null});
      get('voice-default-state').textContent = '未能读取试听引擎';
      const message = get('voice-unavailable');
      message.textContent = error.message;
      message.hidden = false;
    } finally {
      busy = false;
      buttons();
    }
  }

  discard.addEventListener('click', () => {
    if (discard.disabled) return;
    clearRecording();
    for (const choices of [styleChoices, speedChoices, referenceChoices]) choices.clear();
    temporaryEngine = '';
    preferredLanguage = 'auto';
    usingExample = true;
    text.value = text.defaultValue;
    render(state, true);
    feedback.textContent = '已放弃试听修改，QQ 聊天用声未更改。';
    feedback.hidden = false;
    engine.focus({preventScroll:true});
    get('voice-default-state').scrollIntoView({block:'center',behavior:'instant'});
  });

  engine.addEventListener('change', () => {
    clearRecording();
    temporaryEngine = engine.value;
    fields();
  });
  reference.addEventListener('change', () => {
    clearRecording();
    referenceChoices.set(engine.value, reference.value);
    tuningFields();
    window.voiceLab.showReference?.();
    buttons();
  });
  style.addEventListener('change', () => { clearRecording(); styleChoices.set(engine.value, style.value); buttons(); });
  speed.addEventListener('input', () => {
    clearRecording();
    speedChoices.set(engine.value, Number(speed.value));
    buttons();
    get('voice-preview-speed-value').textContent = Number(speed.value).toFixed(2)+'×';
  });
  language.addEventListener('change', () => {
    clearRecording();
    preferredLanguage = language.value;
    text.lang = preferredLanguage === 'auto' ? '' : preferredLanguage;
    if (usingExample) text.value = examples[preferredLanguage];
    buttons();
  });
  text.addEventListener('input', () => { clearRecording(); usingExample = false; buttons(); });
  let pendingLoad;
  function activate() {
    pendingLoad ??= load().finally(() => { pendingLoad = null; });
    return pendingLoad;
  }
  refresh.addEventListener('click', activate);
  makeDefault.addEventListener('click', async () => {
    if (makeDefault.disabled) return;
    busy = true;
    buttons();
    try {
      render(await json('voice-lab/default', {engine:engine.value, reference:reference.value}));
      toast('已保存 QQ 聊天和本机试听的默认声音。');
    } catch (error) {
      toast(error.message);
    } finally {
      busy = false;
      buttons();
    }
  });

  preview.addEventListener('click', async () => {
    const item = selected();
    if (!item || preview.disabled) return;
    const input = {engine:item.id, language:language.value, reference:reference.value, text:text.value.trim()};
    input.speed = Number(speed.value);
    if (!style.disabled) input.style = style.value;
    const caption = [item.label, languageNames[input.language], reference.selectedOptions[0].textContent, input.speed.toFixed(2)+'×'].join(' · ');
    busy = true;
    buttons();
    clearRecording();
    preview.setAttribute('aria-busy', 'true');
    preview.lastChild.textContent = '正在本机合成…';
    try {
      const response = await api('voice-preview', input);
      const nextUrl = URL.createObjectURL(await response.blob());
      player.src = audioUrl = nextUrl;
      player.classList.remove('hidden');
      feedback.textContent = '试听已生成 · ' + caption;
      feedback.hidden = false;
      try { await player.play(); }
      catch { toast('试听已生成，点击播放器即可收听。'); }
    } catch (error) {
      toast(error.message);
    } finally {
      preview.lastChild.textContent = '生成并试听';
      preview.removeAttribute('aria-busy');
      busy = false;
      buttons();
    }
  });
  window.voiceLab = {activate, get pending() { return pendingLoad; }};
})();

(() => {
  const get = id => document.getElementById(id);
  const setup = get('voice-setup'), fields = get('voice-config-fields'), status = get('voice-config-status');
  const candidates = get('voice-candidates'), review = get('voice-import-review'), add = get('voice-add-refs');
  const keys = ['python', 'sourceRoot', 'modelDir', 'packageDir', 'device'];
  let loaded = false, working = false, staged = [], recorded = [];
  const request = (action, input = {}) => json('voice-lab/config', {action, ...input});
  const element = (tag, caption, className) => {
    const node = document.createElement(tag);
    if (caption) node.textContent = caption;
    if (className) node.className = className;
    return node;
  };

  async function run(work) {
    if (working) return;
    working = true;
    fields.disabled = true;
    get('voice-config-retry').hidden = true;
    status.textContent = '正在处理…';
    try { status.textContent = await work(); }
    catch (error) { status.textContent = error.message; }
    finally {
      working = false;
      fields.disabled = !loaded;
      get('voice-config-retry').hidden = loaded;
    }
  }

  function showReference() {
    const id = get('voice-reference').value;
    const selected = ['cosyvoice3','indextts25'].includes(get('voice-engine').value) && recorded.find(row => row.id === id);
    const line = get('voice-selected-source');
    line.hidden = !selected;
    line.textContent = selected ? '当前选择 · ' + selected.label + ' · ' + (selected.sourcePath || selected.path) : '';
  }
  window.voiceLab.showReference = showReference;
  function registered(rows) {
    recorded = rows;
    showReference();
    const list = get('voice-registered');
    list.replaceChildren();
    for (const row of rows) {
      const line = element('div', '', 'voice-registered-row');
      const meta = element('div');
      meta.append(element('strong', row.label), element('small', row.sourcePath || row.path));
      const remove = element('button', '移出清单', 'button ghost small');
      remove.type = 'button';
      remove.setAttribute('aria-label', '移出清单：' + row.label);
      remove.addEventListener('click', () => run(async () => {
        const data = await request('remove', {id:row.id});
        registered(data.references);
        await window.voiceLab.activate();
        return '已移出清单。原文件仍在原处。';
      }));
      line.append(meta, remove);
      list.append(line);
    }
    if (!rows.length) list.append(element('p', '还没有登记参考音。', 'muted'));
  }

  function read() {
    return run(async () => {
      const data = await request('read');
      for (const key of keys) get('voice-cosy-' + key).value = data.cosyvoice3?.[key] || (key === 'device' ? 'cpu' : '');
      for (const key of ['python','sourceRoot','modelDir']) get('voice-index-' + key).value = data.indextts25?.[key] || '';
      registered(data.references);
      loaded = true;
      return '';
    });
  }
  setup.addEventListener('toggle', () => {
    if (setup.open && !loaded) return read();
  });
  get('voice-config-retry').addEventListener('click', read);
  get('voice-save-engine').addEventListener('click', () => run(async () => {
    const config = Object.fromEntries(keys.map(key => [key, get('voice-cosy-' + key).value.trim()]));
    await request('engine', {cosyvoice3:config});
    await window.voiceLab.activate();
    return '已保存引擎位置，可继续添加参考音。';
  }));
  get('voice-save-index').addEventListener('click', () => run(async () => {
    const indextts25 = Object.fromEntries(['python','sourceRoot','modelDir'].map(key => [key,get('voice-index-' + key).value.trim()]));
    await request('index-engine', {indextts25});
    await window.voiceLab.activate();
    return '已保存 IndexTTS 2.5 位置。选好参考音后可在上方试听。';
  }));
  for (const button of setup.querySelectorAll('[data-voice-pick], [data-index-pick]')) {
    const key = button.dataset.indexPick ?? button.dataset.voicePick;
    const prefix = button.dataset.indexPick ? 'voice-index-' : 'voice-cosy-';
    button.addEventListener('click', () => run(async () => {
      const {paths} = await request('pick', {kind:key === 'python' ? 'python' : 'folder'});
      if (!paths.length) return '已取消选择。';
      get(prefix + key).value = paths[0];
      return button.dataset.indexPick ? '已选好位置，点击「保存 IndexTTS 位置」后生效。' : '已选好位置，点击「保存引擎位置」后生效。';
    }));
  }

  function showCandidates(files, truncated, selected) {
    candidates.replaceChildren();
    review.hidden = !files.length;
    const update = () => { add.disabled = !staged.some(row => row.check.checked); };
    staged = files.map(file => {
      const name = file.name || file.path.split(/[\\/]/).pop();
      const row = element('div', '', 'voice-candidate');
      const label = element('label');
      const check = element('input');
      check.type = 'checkbox';
      check.checked = selected;
      check.addEventListener('change', update);
      label.append(check, element('span', name));
      const alias = element('input');
      alias.type = 'text';
      alias.maxLength = 80;
      alias.placeholder = '别名（可选）';
      alias.setAttribute('aria-label', name + ' 的显示名称');
      row.append(label, alias, element('small', file.path));
      candidates.append(row);
      return {path:file.path, check, alias};
    });
    update();
    get('voice-candidate-count').textContent = '候选录音 ' + files.length + ' 条。勾选想保留的声音。'
      + (truncated ? '该目录文件较多，只显示了部分结果。可以直接选择其他文件。' : '');
    return files.length ? '' : '没有找到候选。请选择 WAV、MP3、FLAC 文件或它们所在的文件夹。';
  }
  async function scan(path) {
    const result = await request('scan', {path});
    return showCandidates(result.files, result.truncated, false);
  }
  get('voice-scan-path').addEventListener('click', () => run(async () => {
    const path = get('voice-import-path').value.trim();
    if (!path) return '请粘贴录音文件或文件夹的完整路径。';
    return scan(path);
  }));
  get('voice-pick-folder').addEventListener('click', () => run(async () => {
    const {paths} = await request('pick', {kind:'folder'});
    if (!paths.length) return '已取消选择。';
    get('voice-import-path').value = paths[0];
    return scan(paths[0]);
  }));
  get('voice-pick-files').addEventListener('click', () => run(async () => {
    const {paths} = await request('pick', {kind:'files'});
    return paths.length ? showCandidates(paths.map(path => ({path})), false, true) : '已取消选择。';
  }));
  add.addEventListener('click', () => run(async () => {
    const files = staged.filter(row => row.check.checked).map(row => {
      const label = row.alias.value.trim();
      return label ? {path:row.path, label} : {path:row.path};
    });
    if (!files.length) return '请先勾选录音。';
    const data = await request('add', {files});
    registered(data.references);
    showCandidates([], false, false);
    await window.voiceLab.activate();
    return '参考音清单已保存。可在上方选一条试听，满意后设为默认聊天语音。';
  }));
})();
