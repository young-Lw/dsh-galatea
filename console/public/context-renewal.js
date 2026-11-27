(() => {
  const form = document.getElementById('renewal-form');
  const field = name => document.getElementById('renewal-' + name);
  const select = field('scope');
  const confirmAll = field('all-approved');
  const receipt = field('receipt');
  const feedback = field('feedback');
  const preferences = {
    warmth: ['语气', {gentle: '柔和', warm: '温暖', bright: '明快'}],
    playfulness: ['打趣', {quiet: '少开玩笑', light: '偶尔打趣', natural: '看场合'}],
    emoticons: ['颜文字', {none: '不用', occasional: '偶尔使用'}],
    questions: ['提问', {needed: '有需要时问', sometimes: '偶尔追问'}],
    tilde: ['波浪号', {avoid: '少用', occasional: '偶尔使用'}],
    length: ['回复长度', {short: '简短', natural: '随话题调整'}],
  };
  let scopes = [], requests = [], choices = new Map();
  let lastChoices = '', receiptKey = '', loading = false, sending = false, ready = false, retry = null;
  let revision = 0;

  function node(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function scopeName(scope) {
    const [type, number] = scope.split(':');
    return (type === 'group' ? '群聊 ' : '私聊 ') + number;
  }
  function updateScopes(next) {
    if (ready && scopes.join() === next.join()) return;
    const current = select.value;
    scopes = next;
    select.replaceChildren(new Option(scopes.length ? '选择一个聊天…' : '还没有可选的聊天', ''),
      ...scopes.map(key => new Option(scopeName(key), key)));
    if (scopes.length) select.add(new Option('全部已有群聊和私聊（' + scopes.length + ' 个）', 'all'));
    select.value = scopes.includes(current) || (current === 'all' && scopes.length) ? current : '';
    confirmAll.checked = false;
    select.disabled = !scopes.length;
  }
  function updateChoices(stored) {
    const rows = Object.entries(preferences).filter(([key, [, values]]) => Object.hasOwn(values, stored[key]));
    const signature = JSON.stringify(rows.map(([key]) => [key, stored[key]]));
    if (signature === lastChoices) return;
    const previous = choices;
    choices = new Map();
    const list = field('preference-list');
    list.replaceChildren();
    for (const [key, [label, values]] of rows) {
      const input = node('input');
      input.type = 'checkbox';
      input.value = stored[key];
      input.checked = previous.get(key)?.value === input.value && previous.get(key).checked;
      const row = node('label');
      row.className = 'renewal-check';
      row.append(input, node('span', label + ' · ' + values[input.value]));
      list.append(row);
      choices.set(key, input);
    }
    if (!rows.length) list.append(node('span', '目前没有已保存的表达偏好。'));
    if (lastChoices) confirmAll.checked = false;
    lastChoices = signature;
  }
  function pendingFor(scope) {
    return requests.some(r => r.targets.some(t => t.status === 'pending' && (scope === 'all' || t.scope === scope)));
  }
  function showStatus() {
    const scope = select.value;
    const all = scope === 'all';
    field('confirm-all').hidden = !all;
    field('all-label').textContent = '同时切换以上全部 ' + scopes.length + ' 个聊天';
    const waiting = pendingFor(scope);
    field('submit').disabled = !ready || sending || !scope || (all && !confirmAll.checked) || waiting;
    field('hint').textContent = waiting ? '正在等待聊天服务切换，完成后会在这里显示。' : '若正在回复，会等这一轮结束再切换。';
    const recent = requests.find(r => !scope || all || r.targets.some(t => t.scope === scope));
    const targets = recent?.targets.filter(t => !scope || all || t.scope === scope) ?? [];
    const key = JSON.stringify([scope, recent?.id, targets]);
    if (key === receiptKey) return;
    receiptKey = key;
    receipt.replaceChildren();
    if (!targets.length) return;
    const counts = {pending: 0, applied: 0, failed: 0};
    const labels = {applied: '已按新设定续聊', pending: '等待聊天服务处理', failed: '切换失败，请检查聊天服务后再试'};
    for (const t of targets) if (Object.hasOwn(counts, t.status)) counts[t.status]++;
    const title = node('strong', '最近一次切换');
    const rows = targets.map(t => node('li', scopeName(t.scope) + ' · ' + (labels[t.status] || '状态待确认')));
    const list = node('ul');
    list.append(...rows);
    receipt.append(title);
    if (targets.length === 1) receipt.append(list);
    else {
      const detail = node('details');
      detail.append(node('summary', '已生效 ' + counts.applied + '，等待 ' + counts.pending + '，失败 ' + counts.failed), list);
      receipt.append(detail);
    }
  }
  async function refresh() {
    if (loading || sending || !document.getElementById('view-identity').classList.contains('active') || document.hidden) return;
    loading = true;
    const requestedAt = revision;
    try {
      const view = await json('context-renewal');
      if (requestedAt !== revision) return;
      updateScopes(view.scopes);
      updateChoices(view.preferences);
      requests = view.requests;
      if (retry && requests.some(r => r.id === retry.id)) {
        retry = null;
        feedback.textContent = '聊天服务已收到这次切换。';
      }
      ready = true;
      if (feedback.dataset.readError) { feedback.textContent = ''; delete feedback.dataset.readError; }
      showStatus();
    } catch {
      if (requestedAt !== revision) return;
      ready = false;
      feedback.dataset.readError = '1';
      feedback.textContent = '暂时读不到切换状态，页面会再试。';
      showStatus();
    } finally { loading = false; }
  }
  form.addEventListener('change', event => {
    if (event.target !== confirmAll) confirmAll.checked = false;
    feedback.textContent = '';
    showStatus();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    showStatus();
    if (field('submit').disabled) return;
    const scope = select.value;
    const pauseFields = [...choices].filter(([, input]) => input.checked).map(([key]) => key);
    const signature = JSON.stringify([scope, pauseFields]);
    if (retry?.signature !== signature) retry = {signature, id: crypto.randomUUID()};
    revision++;
    sending = true;
    showStatus();
    try {
      const response = await json('context-renewal', {id: retry.id, scope, pauseFields});
      requests = [response, ...requests.filter(r => r.id !== response.id)];
      retry = null;
      confirmAll.checked = false;
      feedback.textContent = '切换已登记，进度见下方。';
    } catch {
      feedback.textContent = '未确认登记成功。请查看下方状态，必要时可再点一次。';
    } finally {
      sending = false;
      showStatus();
      void refresh();
    }
  });
  const page = document.getElementById('view-identity');
  new MutationObserver(() => { void refresh(); }).observe(page, {attributes: true, attributeFilter: ['class']});
  void refresh();
  setInterval(refresh, 5000);
})();
