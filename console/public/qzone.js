(() => {
  const byId = name => document.getElementById('qzone-' + name);
  const panel = byId('panel');
  const view = document.getElementById('view-personality');
  const author = byId('author');
  const friend = byId('friend');
  const probability = byId('probability');
  const live = byId('live');
  const notice = byId('notice');
  const posts = byId('posts');
  let settings = null;
  let names = new Map();
  let loadedFriends = false;
  let editing = false;
  let reading = false;
  let showing = false;
  let session = 0;
  let listVersion = 0;
  let expanded = null;
  let channel = null;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function button(text, onClick) {
    const node = element('button', text, 'text-button');
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }
  function option(id, text) {
    const node = element('option', text);
    node.value = id;
    return node;
  }
  function displayName(id) {
    return names.get(id) ? names.get(id) + ' · ' + id : 'QQ ' + id;
  }
  function displayDate(seconds) {
    return seconds > 0 ? new Date(seconds * 1000).toLocaleString('zh-CN', {timeZone:'Asia/Hong_Kong'}) : '';
  }
  function isVisible() {
    return panel.open && view.classList.contains('active') && !document.hidden;
  }
  function active(version) {
    return version === session && isVisible();
  }
  function clearPosts() {
    listVersion++;
    expanded = null;
    reading = false;
    posts.replaceChildren();
  }
  function controls() {
    const locked = !settings || editing;
    author.disabled = locked || !settings.allowedFriends.length;
    byId('read').disabled = author.disabled || !author.value || reading;
    byId('load-friends').disabled = locked;
    friend.disabled = locked || !loadedFriends;
    byId('add').disabled = friend.disabled || !friend.value;
    probability.disabled = locked;
    live.disabled = locked;
    byId('save-probability').disabled = locked || probability.value === '' ||
      !probability.validity.valid || Number(probability.value) === Math.round(settings.replyProbability * 100);
    for (const item of byId('allowed').querySelectorAll('button')) item.disabled = locked;
    for (const item of byId('allowed').querySelectorAll('input')) item.disabled = locked;
  }
  function liveStatus() {
    if (!settings) return '等待读取本机设置';
    if (!settings.liveEnabled) return '已关闭，手动查看仍可使用。';
    if (!settings.liveAllowedFriends.length) return '已开启，请在名单中勾选允许主动评论的好友。';
    if (settings.replyProbability === 0) return '概率上限为 0%，已暂停主动评论。';
    return '已允许向 ' + settings.liveAllowedFriends.length + ' 位好友的可见新说说发表评论。';
  }
  function renderFriends(selectedAuthor = author.value, selectedFriend = friend.value) {
    const ids = settings?.allowedFriends || [];
    const list = byId('allowed');
    list.replaceChildren();
    author.replaceChildren(option('', ids.length ? '选择已允许的好友' : '请先在下方允许查看好友'));
    for (const id of ids) {
      const label = displayName(id);
      author.append(option(id, label));
      const row = element('li');
      const permission = element('label', undefined, 'qzone-permission');
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.checked = settings.liveAllowedFriends.includes(id);
      checkbox.setAttribute('aria-label', '允许主动查看和评论 ' + label + ' 的新说说');
      checkbox.addEventListener('change', () => {
        const liveAllowedFriends = checkbox.checked ? [...settings.liveAllowedFriends,id] : settings.liveAllowedFriends.filter(value => value !== id);
        void save({liveAllowedFriends}, checkbox.checked ? '已允许对该好友主动评论。' : '已撤销对该好友的主动权限。');
      });
      permission.append(checkbox, element('span', '允许主动评论'));
      const remove = button('移除', () => save({
        allowedFriends:ids.filter(allowed => allowed !== id),
        liveAllowedFriends:settings.liveAllowedFriends.filter(value => value !== id),
      }, '已移除该好友的查看和主动评论权限。'));
      remove.setAttribute('aria-label', '移除 ' + label);
      row.append(element('span', label), permission, remove);
      list.append(row);
    }
    author.value = ids.includes(selectedAuthor) ? selectedAuthor : ids.length === 1 ? ids[0] : '';
    const available = Array.from(names.keys()).filter(id => !ids.includes(id));
    friend.replaceChildren(option('', !loadedFriends ? '请先读取好友名单' : available.length ? '选择要加入的好友' : '没有可添加的好友'));
    for (const id of available) friend.append(option(id, displayName(id)));
    friend.value = available.includes(selectedFriend) ? selectedFriend : '';
    live.checked = settings?.liveEnabled === true;
    byId('live-status').textContent = liveStatus();
    const outcome = byId('outcome');
    const last = settings?.lastInteraction;
    const labels = {confirmed:'已确认发表',unknown:'发表结果未确认',rejected:'平台未接受',duplicate:'已处理过这条说说',stale:'来源或授权发生变化',skipped:'本次略过',unavailable:'暂时无法读取',invalid:'未取得有效评论', 'model-failed':'本次未能生成评论'};
    outcome.hidden = !last || !Object.hasOwn(labels,last.status) || !(last.at > 0);
    outcome.textContent = outcome.hidden ? '' : '最近一次空间机会 · ' + displayDate(last.at / 1000) + ' · ' + labels[last.status];
    controls();
  }
  function discard() {
    session++;
    clearPosts();
    settings = null;
    names = new Map();
    loadedFriends = false;
    editing = false;
    probability.value = '';
    renderFriends();
    notice.textContent = '';
    byId('reload').hidden = true;
  }
  async function loadSettings() {
    discard();
    if (!isVisible()) return;
    const version = session;
    notice.textContent = '正在读取本机设置…';
    try {
      const value = await json('qzone/status', {});
      if (!active(version)) return;
      settings = value;
      probability.value = String(Math.round(value.replyProbability * 100));
      renderFriends();
      notice.textContent = value.allowedFriends.length ? '' : '展开「好友权限与主动评论」，选择你允许查看的好友。';
    } catch (error) {
      if (!active(version)) return;
      notice.textContent = error.message;
      byId('reload').hidden = false;
    }
  }
  function syncVisibility() {
    const visible = isVisible();
    if (visible === showing) return;
    showing = visible;
    if (visible) void loadSettings();
    else discard();
  }
  async function loadFriends() {
    if (!settings || editing) return;
    const version = session;
    editing = true;
    controls();
    notice.textContent = '正在读取 QQ 好友名单…';
    try {
      const {friends} = await json('qzone/friends', {});
      if (!active(version)) return;
      names = new Map(friends.map(row => [row.id, row.name]));
      loadedFriends = true;
      renderFriends();
      notice.textContent = friends.length ? '好友名单已载入。' : '当前账号没有返回好友。';
    } catch (error) {
      if (!active(version)) return;
      names.clear();
      loadedFriends = false;
      clearPosts();
      renderFriends();
      notice.textContent = error.message;
    } finally {
      if (active(version)) { editing = false; controls(); }
    }
  }
  async function save(changes, message, selectedAuthor = author.value) {
    if (!settings || editing) return;
    const version = session;
    editing = true;
    clearPosts();
    controls();
    notice.textContent = '正在保存…';
    try {
      const {revision, allowedFriends, replyProbability, liveEnabled, liveAllowedFriends} = settings;
      const next = await json('qzone/settings', {revision, allowedFriends, replyProbability, liveEnabled, liveAllowedFriends, ...changes});
      channel?.postMessage('settings-changed');
      if (!active(version)) {
        if (isVisible()) void loadSettings();
        return;
      }
      settings = next;
      if (Object.hasOwn(changes, 'replyProbability')) probability.value = String(Math.round(next.replyProbability * 100));
      renderFriends(selectedAuthor);
      notice.textContent = message;
    } catch (error) {
      if (!active(version)) return;
      // Conflicting edits and unknown save outcomes both need a fresh local revision.
      discard();
      notice.textContent = error.message;
      byId('reload').hidden = false;
    } finally {
      if (active(version)) { editing = false; controls(); }
    }
  }
  function renderComments(detail) {
    const section = element('div', undefined, 'qzone-comments');
    if (!detail.comments.length) section.append(element('p', '本页没有可核对的评论。', 'muted'));
    else section.append(element('p', '本页一级评论 ' + detail.comments.length + ' 条，楼中楼只显示空间此次返回的回复。', 'muted'));
    for (const comment of detail.comments) {
      const item = element('article', undefined, 'qzone-comment');
      item.append(element('strong', comment.name || 'QQ ' + comment.author), element('p', comment.text));
      if (comment.replies.length) {
        const children = element('details', undefined, 'qzone-replies');
        children.append(element('summary', '楼中楼回复（' + comment.replies.length + '）'));
        for (const reply of comment.replies) {
          const row = element('div');
          row.append(element('strong', reply.name || 'QQ ' + reply.author), element('p', reply.text));
          children.append(row);
        }
        item.append(children);
      }
      section.append(item);
    }
    if (detail.omitted) section.append(element('p', '部分条目超出本次显示范围或缺少可核对的来源，已略过。', 'muted'));
    return section;
  }
  async function toggleDetail(post, owner, trigger, detailSlot, body, version) {
    if (!settings || editing || version !== listVersion || author.value !== owner) return;
    const previous = expanded;
    if (previous) {
      previous.slot.replaceChildren();
      previous.trigger.setAttribute('aria-expanded', 'false');
    }
    expanded = null;
    if (previous?.slot === detailSlot) return;
    const current = {slot:detailSlot, trigger};
    expanded = current;
    trigger.setAttribute('aria-expanded', 'true');
    detailSlot.textContent = '正在核对说说与评论…';
    try {
      const detail = await json('qzone/detail', {author:owner, ref:post.ref});
      if (expanded !== current || version !== listVersion || !isVisible()) return;
      if (detail.author !== owner || detail.tid !== post.tid) throw new Error('这条说说的来源已经变化，请重新查看。');
      body.textContent = detail.text || (post.imageCount ? '' : '本条没有可展示的正文。');
      body.hidden = !body.textContent;
      detailSlot.replaceChildren(renderComments(detail));
    } catch (error) {
      if (expanded !== current || version !== listVersion || !isVisible()) return;
      clearPosts();
      notice.textContent = error.message;
      controls();
    }
  }
  function postCard(post, owner, version, index) {
    const card = element('article', undefined, 'qzone-post');
    const header = element('header');
    header.append(element('strong', displayName(owner)), element('small', displayDate(post.time)));
    card.append(header);
    const body = element('p', post.text || (post.imageCount ? '' : '本条没有可展示的正文。'), 'qzone-text');
    body.hidden = !body.textContent;
    card.append(body);
    if (post.imageCount) card.append(element('small', '附图 ' + post.imageCount + ' 张', 'muted'));
    const actions = element('div', undefined, 'qzone-post-actions');
    const slot = element('div');
    slot.id = 'qzone-comment-list-' + index;
    const trigger = button('查看评论' + (Number.isSafeInteger(post.commentCount) ? '（' + post.commentCount + '）' : ''), () =>
      toggleDetail(post, owner, trigger, slot, body, version));
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', slot.id);
    actions.append(trigger);
    card.append(actions, slot);
    return card;
  }
  async function readPosts() {
    const owner = author.value;
    if (!settings?.allowedFriends.includes(owner) || editing || reading) return;
    clearPosts();
    const version = listVersion;
    reading = true;
    controls();
    notice.textContent = '正在读取这位好友的最近说说…';
    try {
      const result = await json('qzone/posts', {author:owner});
      if (version !== listVersion || !isVisible()) return;
      if (result.author !== owner) throw new Error('好友来源发生变化，请重新选择。');
      posts.replaceChildren(...result.posts.map((post, index) => postCard(post, owner, version, index)));
      notice.textContent = result.posts.length ? '本次可查看 ' + result.posts.length + ' 条说说。' : '本次没有返回可见说说。';
    } catch (error) {
      if (version === listVersion && isVisible()) notice.textContent = error.message;
    } finally {
      if (version === listVersion && isVisible()) { reading = false; controls(); }
    }
  }
  byId('load-friends').addEventListener('click', loadFriends);
  byId('add').addEventListener('click', () => {
    if (friend.value && names.has(friend.value)) void save({allowedFriends:[...settings.allowedFriends, friend.value]}, '已加入手动查看名单。', friend.value);
  });
  friend.addEventListener('change', controls);
  author.addEventListener('change', () => { clearPosts(); notice.textContent = ''; controls(); });
  probability.addEventListener('input', controls);
  live.addEventListener('change', () => {
    void save({liveEnabled:live.checked}, live.checked ? '已开启空间主动评论。' : '已关闭空间主动评论。');
  });
  byId('save-probability').addEventListener('click', () => {
    if (!byId('save-probability').disabled) void save({replyProbability:Number(probability.value) / 100}, '已保存主动评论概率上限。');
  });
  byId('read').addEventListener('click', readPosts);
  byId('reload').addEventListener('click', loadSettings);
  panel.addEventListener('toggle', syncVisibility);
  document.addEventListener('visibilitychange', syncVisibility);
  new MutationObserver(syncVisibility).observe(view, {attributes:true, attributeFilter:['class']});
  document.getElementById('refresh-participation').addEventListener('click', () => { if (isVisible()) void loadSettings(); });
  if (typeof BroadcastChannel === 'function') {
    channel = new BroadcastChannel('social-console-qzone');
    channel.onmessage = event => {
      if (event.data === 'settings-changed' && isVisible()) void loadSettings();
    };
  }
  window.addEventListener('pagehide', () => { showing = false; discard(); });
  window.addEventListener('pageshow', syncVisibility);
  syncVisibility();
})();
