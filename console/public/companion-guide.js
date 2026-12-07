// Guide questions stay in this panel unless the user explicitly requests an available model explanation.
(() => {
  const root = document.getElementById('companion-guide');
  if (!root) return;
  const restore = document.getElementById('companion-guide-restore');
  const idleMs = 10 * 60 * 1000;
  const turnLimit = 4;
  const mascot = '<span class="guide-mascot" aria-hidden="true"><i></i></span>';
  root.innerHTML = `
    <button type="button" id="companion-guide-launcher"
      aria-expanded="false" aria-controls="companion-guide-panel">${mascot}<span id="companion-guide-launcher-label">使用向导</span></button>
    <section id="companion-guide-panel" aria-labelledby="companion-guide-title" hidden>
      <header class="guide-header">
        ${mascot}
        <div><h2 id="companion-guide-title">控制台使用向导</h2><p>问答仅在本次打开时保留</p></div>
        <button type="button" id="companion-guide-size" class="guide-size" title="点按切换大小，也可拖动或用方向键调整" aria-label="调整聊天窗大小，点按切换预设，方向键调整尺寸">⤢</button>
        <button type="button" id="companion-guide-close" class="guide-icon" title="关闭并清空问答" aria-label="关闭并清空问答">×</button>
      </header>
      <div class="guide-scroll">
        <div id="companion-guide-starters"><h3>想了解哪个功能？</h3><div class="guide-choices"></div><a href="/guide/handbook" target="_blank" rel="noopener">查阅完整控制台手册</a></div>
        <div id="companion-guide-turns" role="log" aria-label="本次问答" aria-live="polite" aria-relevant="additions"></div>
      </div>
      <form id="companion-guide-form" autocomplete="off">
        <label class="guide-visually-hidden" for="companion-guide-question">你的控制台问题</label>
        <input type="text" id="companion-guide-question" placeholder="直接问我控制台怎么用…" maxlength="240" autocomplete="off">
        <button type="submit">提问</button>
      </form>
      <div class="guide-tools">
        <button type="button" id="companion-guide-review" aria-controls="companion-guide-turns" aria-expanded="false">问答记录</button>
        <button type="button" id="companion-guide-dock">移到左侧</button>
        <button type="button" id="companion-guide-hide">隐藏悬浮入口</button>
      </div>
    </section>`;

  const find = id => root.querySelector('#companion-guide-' + id);
  const launcher = find('launcher');
  const panel = find('panel');
  const question = find('question');
  const turns = find('turns');
  const starters = find('starters');
  const scroll = root.querySelector('.guide-scroll');
  const knowledge = window.CompanionKnowledge;
  const compatible = knowledge?.revision === Number(root.dataset.companionKnowledge);
  let previousId = null;
  let deadline = 0;
  let idleTimer;
  let navigation = null;
  let resumeCard = null;
  let presentation = null;
  let explanationRequest = null;
  let nextStepsId = 0;
  let avatarSession = null;
  let gesture = null;
  let afterDrag = false;
  let userHidLauncher = false;

  function positionGuide() {
    if (!restore) {
      skin?.refresh();
      return;
    }
    const view = document.querySelector('nav [data-view].active')?.dataset.view;
    const inToolbar = panel.hidden && ['home','voice','agents'].includes(view);
    root.toggleAttribute('data-guide-toolbar', inToolbar && !userHidLauncher);
    root.hidden = panel.hidden && (inToolbar || userHidLauncher);
    restore.hidden = !root.hidden;
    restore.textContent = inToolbar && !userHidLauncher ? (resumeCard ? '查看步骤' : '使用向导') : '显示使用向导';
    restore.setAttribute('aria-controls', panel.id);
    restore.setAttribute('aria-expanded', String(!panel.hidden));
    skin?.refresh();
  }

  // The renderer is optional. No question, account data or navigation target enters it.
  let skin;
  let stage;
  try { skin = window.CompanionSkin?.mount(root); }
  catch { root.dataset.skinMode = 'static'; }
  if (skin) stage = window.CompanionPrivateSkin?.mountStage?.(root,launcher,panel,question,find('dock'));
  function showState(value) { skin?.setState(value); stage?.setState(value); }
  const appearance = document.getElementById('companion-skin-mode');
  const skinNote = document.getElementById('companion-skin-note');
  if (appearance && skinNote) {
    if (skin) {
      const key = 'galatea.console.guide.skin';
      const privateOption = appearance.querySelector('option[value="private"]');
      let savedMode;
      const applyMode = () => {
        const hasPrivate = privateOption && !privateOption.disabled;
        appearance.value = savedMode === 'static' || savedMode === 'book' ? savedMode : hasPrivate ? 'private' : 'book';
        skin.setMode(appearance.value);
        stage?.refresh();
        skinNote.textContent = appearance.value === 'private'
          ? '点击角色，在脚下提问。可拖动角色，或用 Tab 选中后按方向键移动。启用减少动态效果时，角色用静态画面回应。'
          : appearance.value === 'static' ? '静态书签仍可点击提问。' : '鼠标靠近时，书签会看向指针。系统开启减少动态效果时，双眼会保持居中。';
      };
      try { savedMode = window.localStorage.getItem(key); } catch { /* Session-only preference. */ }
      applyMode();
      document.addEventListener('companion-presentation', ({detail}) => {
        if (!privateOption) return;
        const available = !!window.CompanionPrivateSkin && detail?.skin?.format === 'sampled-mesh-v1';
        privateOption.disabled = privateOption.hidden = !available;
        stage?.setAvailable(available && detail.skin.expressions === 'poses-v1', available && detail.skin.wryGlints===true,
          available && detail.skin.idlePlay===true,available && detail.skin.idlePlayAlt===true);
        applyMode();
      });
      appearance.disabled = false;
      appearance.addEventListener('change', () => {
        savedMode = appearance.value;
        applyMode();
        try { window.localStorage.setItem(key, appearance.value); }
        catch { skinNote.textContent = '外观已切换。当前浏览器只允许本页临时使用这个选择。'; }
      });
      window.addEventListener('storage', event => {
        if (event.key === key || event.key === null) {
          savedMode = event.newValue;
          applyMode();
        }
      });
    } else {
      appearance.value = 'static';
      skinNote.textContent = '轻量外观暂不可用，静态书签仍可点击提问。';
    }
  }

  function cancelExplanation() {
    explanationRequest?.abort();
    explanationRequest = null;
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function closeAvatars() {
    if (!avatarSession) return;
    avatarSession.controller.abort();
    for (const url of avatarSession.images.values()) URL.revokeObjectURL(url);
    avatarSession = null;
  }

  function showAvatar(row, url) {
    if (!url || row.querySelector('img')) return;
    const image = element('img');
    image.alt = '';
    image.addEventListener('error', () => image.remove(), {once:true});
    image.src = url;
    row.append(image);
  }

  function loadReviewAvatars() {
    if (avatarSession || !turns.children.length) return;
    const session = {controller:new AbortController(),images:new Map()};
    avatarSession = session;
    for (const side of ['role','owner']) {
      void (async () => {
        try {
          const response = await fetch('/api/chat-avatar/'+side,{signal:session.controller.signal,redirect:'error'});
          if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) return;
          const blob = await response.blob();
          if (session !== avatarSession || !blob.size) return;
          const url = URL.createObjectURL(blob);
          session.images.set(side,url);
          turns.querySelectorAll('[data-guide-avatar="'+side+'"]').forEach(node => showAvatar(node,url));
        } catch { /* Each side already has a local portrait or letter. */ }
      })();
    }
  }

  function messageRow(side, bubble) {
    const row = element('div', null, 'guide-chat-row');
    row.dataset.side = side;
    const name = side === 'owner' ? '你' : presentation?.name || '向导';
    row.setAttribute('role','group');
    row.setAttribute('aria-label',name);
    const avatar = element('span', Array.from(name)[0], 'guide-history-avatar');
    avatar.dataset.guideAvatar = side;
    avatar.setAttribute('aria-hidden','true');
    showAvatar(avatar,avatarSession?.images.get(side));
    row.append(avatar,bubble);
    return row;
  }

  function setReview(open) {
    if (open) root.dataset.guideReview = 'open';
    else delete root.dataset.guideReview;
    find('review').setAttribute('aria-expanded',String(open));
    find('review').textContent = open ? '回到浮窗' : '问答记录';
    find('title').textContent = open ? '本次问答' : '控制台使用向导';
    if (open) loadReviewAvatars();
    stage?.refresh();
  }

  function clearPanel(returnFocus) {
    cancelExplanation();
    navigation?.abort();
    navigation = null;
    resumeCard = null;
    window.clearTimeout(idleTimer);
    previousId = null;
    deadline = 0;
    question.value = '';
    turns.replaceChildren();
    closeAvatars();
    setReview(false);
    starters.hidden = false;
    panel.hidden = true;
    launcher.hidden = false;
    delete launcher.dataset.resume;
    find('launcher-label').textContent = '使用向导';
    launcher.setAttribute('aria-expanded', 'false');
    showState('idle');
    positionGuide();
    if (returnFocus) (root.hidden && restore ? restore : launcher).focus({preventScroll:true});
  }

  function expired() {
    if (!deadline || Date.now() < deadline) return false;
    clearPanel(panel.contains(document.activeElement) && !document.hidden);
    return true;
  }

  function touchPanel() {
    if (panel.hidden || expired()) return;
    window.clearTimeout(idleTimer);
    deadline = Date.now() + idleMs;
    idleTimer = window.setTimeout(expired, idleMs);
  }

  function collapseToSteps(card) {
    cancelExplanation();
    // Keep the existing idle deadline running while the user works on the original form.
    resumeCard = card;
    setReview(false);
    panel.hidden = true;
    launcher.hidden = false;
    launcher.dataset.resume = 'true';
    find('launcher-label').textContent = '查看步骤';
    launcher.setAttribute('aria-expanded', 'false');
    showState('idle');
    positionGuide();
  }

  function choiceButton(entry, text, asked = text) {
    const button = element('button', text, 'guide-choice');
    button.type = 'button';
    button.addEventListener('click', () => {
      if (panel.hidden || expired()) return;
      const found = knowledge.search(asked,{roleName:presentation?.name});
      present(asked, {status:'match', items:[entry],focus:found.items[0]?.id === entry.id ? found.focus : 'overview'});
    });
    return button;
  }

  function addExplanation(answer, entry, asked) {
    const focus = answer.dataset.guideFocus;
    let source = entry[focus];
    if (focus === 'where') source = '在「' + entry.pageTitle + '」里找「' + entry.target.label + '」。';
    if (focus === 'steps') source = entry.steps.join(' ');
    if (focus === 'scope') source = entry.scope ? '适用于' + entry.scope + '。' : entry.explanation;
    if (!source || focus === 'overview') source = presentation?.local?.[entry.id] || entry.explanation;
    if (typeof source !== 'string' || !source) return;
    if (!answer.dataset.guideModelAnswer) answer.querySelector('.guide-spoken').textContent = source;
    const details = element('details', null, 'guide-explanation');
    details.dataset.guideExplanation = entry.id;
    const title = presentation?.name ? presentation.name + '的讲解' : '本地讲解';
    details.append(element('summary', title), element('p', source));
    if (presentation?.modelAvailable === true) {
      const button = element('button', '发给 DSH，只讲解这一次', 'guide-target');
      button.type = 'button';
      const result = element('p');
      let pending = null;
      result.setAttribute('role','status');
      button.addEventListener('click', async () => {
        if (panel.hidden || expired() || button.disabled) return;
        cancelExplanation();
        const attempt = new AbortController();
        pending = attempt;
        explanationRequest = attempt;
        button.disabled = true;
        showState('searching');
        result.textContent = '正在讲解…';
        try {
          const reply = await json('companion-explain',{id:entry.id,revision:knowledge.revision,question:asked,requested:true},attempt.signal);
          if (!attempt.signal.aborted && result.isConnected) {
            showState(reply.source === 'model' ? 'answering' : 'unavailable');
            result.textContent = reply.source === 'model' ? reply.text :
              reply.reason === 'limit' ? '本次已达到讲解次数或正在处理另一问，可继续看上面的本地说明。' : '本次沿用上面的本地说明。';
          }
        } catch {
          if (!attempt.signal.aborted && result.isConnected) {
            showState('unavailable');
            result.textContent = '连接未完成，可继续看上面的本地说明。';
          }
        } finally {
          if (explanationRequest === attempt) explanationRequest = null;
          pending = null;
          if (attempt.signal.aborted) result.textContent = '';
          button.disabled = false;
        }
      });
      details.addEventListener('toggle', () => {
        if (!details.open && pending === explanationRequest && pending) {
          cancelExplanation();
          showState('listening');
        }
      });
      details.append(button,result);
    }
    const previous = answer.querySelector('.guide-explanation');
    if (previous) {
      details.open = previous.open;
      previous.replaceWith(details);
    } else answer.insertBefore(details,answer.querySelector('[data-guide-target]'));
  }

  document.addEventListener('companion-presentation', ({detail}) => {
    if (!compatible || detail?.revision !== knowledge.revision || !detail.local) return;
    presentation = detail;
    for (const card of turns.querySelectorAll('[data-guide-card]')) {
      // The console's existing bootstrap can complete after the first local question.
      addExplanation(card,knowledge.get(card.dataset.guideCard),card.closest('.guide-turn').querySelector('.guide-question-bubble').textContent);
    }
  });

  function answerCard(entry, asked, focus = 'overview') {
    const answer = element('div', null, 'guide-answer');
    answer.dataset.guideCard = entry.id;
    answer.dataset.guideFocus = focus;
    const speech = element('p', null, 'guide-spoken');
    const facts = element('div', null, 'guide-card-facts');
    facts.id = 'companion-guide-steps-' + (++nextStepsId);
    const showSteps = element('button','看详细步骤','guide-show-steps');
    showSteps.type = 'button';
    showSteps.setAttribute('aria-controls',facts.id);
    showSteps.setAttribute('aria-expanded','false');
    showSteps.addEventListener('click', () => {
      const show = showSteps.getAttribute('aria-expanded') !== 'true';
      showSteps.setAttribute('aria-expanded', String(show));
      answer.toggleAttribute('data-steps-open',show);
      showSteps.textContent = show ? '收起详细步骤' : '看详细步骤';
    });
    facts.append(element('p', entry.pageTitle, 'guide-page'), element('h3', entry.title));
    const steps = element('ol');
    for (const step of entry.steps) steps.append(element('li', step));
    facts.append(steps);
    if (entry.note) facts.append(element('p', entry.note, 'guide-note'));
    answer.append(speech,showSteps,facts);
    const insideGuide = entry.target.surface === 'guide';
    const link = element('button', insideGuide ? '打开' + entry.target.label + ' →' : '带我去' + entry.pageTitle + ' →', 'guide-target');
    link.type = 'button';
    link.dataset.guideTarget = entry.id;
    const status = element('p', null, 'guide-error');
    status.setAttribute('role', 'status');
    status.hidden = true;
    link.addEventListener('click', async () => {
      if (panel.hidden || expired() || link.disabled) return;
      if (insideGuide && entry.target.id === 'companion-guide-review') {
        if (!root.dataset.guideReview) toggleReview();
        else find('size').focus({preventScroll:true});
        return;
      }
      navigation?.abort();
      const attempt = new AbortController();
      navigation = attempt;
      link.disabled = true;
      showState('searching');
      try {
        if (!compatible || !await window.openCompanionGuideTarget?.(entry.id, attempt.signal)) {
          throw new Error('guide target unavailable');
        }
        // The target keeps keyboard focus. The guide can be reopened to review these steps.
        if (!attempt.signal.aborted && link.isConnected) {
          previousId = entry.id;
          collapseToSteps(answer);
        }
      } catch {
        if (!attempt.signal.aborted && link.isConnected) {
          status.textContent = '当前入口暂时无法使用。请核对上面的页面和启用条件。';
          status.hidden = false;
          showState('unavailable');
        }
      } finally {
        if (navigation === attempt) navigation = null;
        link.disabled = false;
      }
    });
    answer.append(link, status);
    addExplanation(answer,entry,asked);
    return answer;
  }

  function present(asked, result) {
    touchPanel();
    if (panel.hidden) return;
    cancelExplanation();
    navigation?.abort();
    navigation = null;
    question.value = '';
    const turn = element('div', null, 'guide-turn');
    turn.append(messageRow('owner',element('p', asked, 'guide-question-bubble')));
    previousId = null;
    if (result.status === 'match' && result.items.length) {
      previousId = result.items[0].id;
      turn.append(messageRow('role',answerCard(result.items[0],asked,result.focus)));
    } else {
      const clarification = element('div', null, 'guide-answer');
      const ambiguous = result.status === 'ambiguous';
      const overview = result.status === 'overview';
      const message = overview ? (result.scope === 'plugin'
        ? '插件可以聊天和发语音、陪读网页、看视频，也能管理提醒、关注更新和收藏。想先了解哪一个？'
        : '可以直接用自己的话问我。我能解释控制台功能、帮你找到设置，也能接着讲怎么操作。比如可以问语音怎么调，或怎样跟踪 UP 主更新。')
        : ambiguous ? '这可能涉及几项操作，你想先了解哪一项？' : '我在本地资料里没找到足够明确的答案。可以告诉我你想做什么，或说一下页面上的控件名。';
      clarification.append(element('p',message));
      if (ambiguous || overview) {
        const options = element('div', null, 'guide-choices');
        for (const entry of ambiguous ? result.items.slice(0,3) : starterCards()) {
          options.append(choiceButton(entry,ambiguous ? entry.title : entry.question,ambiguous ? asked : entry.question));
        }
        clarification.append(options);
      }
      if (!overview && presentation?.modelAvailable && knowledge.rank(asked,{roleName:presentation.name}).length)
        addLookup(clarification,asked);
      const manual = element('a','查阅完整控制台手册');
      manual.href = '/guide/handbook';
      manual.target = '_blank';
      manual.rel = 'noopener';
      clarification.append(manual);
      turn.append(messageRow('role',clarification));
    }
    starters.hidden = true;
    turns.append(turn);
    showState(result.status === 'unknown' ? 'unavailable' : 'answering');
    if (turns.children.length > turnLimit) turns.firstElementChild.remove();
    if (root.dataset.guideReview) loadReviewAvatars();
    question.focus({preventScroll:true});
    // Scroll inside the guide only; the underlying settings page may contain an unsaved draft.
    scroll.scrollTop += turn.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  }

  function open() {
    if (!panel.hidden || document.querySelector('dialog[open]')) return;
    expired(); // A background tab might have suspended the deadline timer.
    userHidLauncher = false;
    panel.hidden = false;
    delete launcher.dataset.resume;
    find('launcher-label').textContent = '关闭并清空问答';
    launcher.setAttribute('aria-expanded', 'true');
    showState(!compatible ? 'unavailable' : 'listening');
    positionGuide();
    touchPanel();
    if (resumeCard) {
      if (resumeCard.closest('.guide-turn') !== turns.lastElementChild) setReview(true);
      const heading = resumeCard.querySelector('h3');
      const focusTarget = heading.getClientRects().length ? heading : resumeCard.querySelector('.guide-show-steps');
      if (focusTarget === heading) heading.tabIndex = -1;
      focusTarget.focus({preventScroll:true});
      scroll.scrollTop += resumeCard.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      resumeCard = null;
    } else {
      (compatible ? question : find('close')).focus({preventScroll:true});
    }
  }

  function starterCards() {
    return ['target-frequency','create-reminder','chat-voice','start-reading'].map(knowledge.get);
  }

  function addLookup(box,asked) {
    const button = element('button','请 DSH 帮我从本地资料中找一次','guide-target');
    button.type = 'button';
    const status = element('p');
    status.setAttribute('role','status');
    box.append(button,status);
    button.addEventListener('click',async () => {
      if (panel.hidden || expired() || button.disabled) return;
      cancelExplanation();
      const attempt = new AbortController();
      explanationRequest = attempt;
      button.disabled = true;
      status.textContent = '正在核对相关资料…';
      showState('searching');
      try {
        const reply = await json('companion-explain',{lookup:true,question:asked,revision:knowledge.revision,requested:true},attempt.signal);
        if (attempt.signal.aborted || !box.isConnected) return;
        const selected = reply.source === 'model' && knowledge.get(reply.cardId);
        if (selected && reply.text) {
          const card = answerCard(selected,asked);
          card.dataset.guideModelAnswer = 'true';
          card.querySelector('.guide-spoken').textContent = reply.text;
          previousId = selected.id;
          box.replaceWith(card);
          showState('answering');
        } else {
          showState('unavailable');
          status.textContent = reply.reason === 'limit' ? '本次讲解额度已用完或另一个问题正在处理。' : '已有资料还不足以确定。';
        }
      } catch {
        if (!attempt.signal.aborted && box.isConnected) {
          showState('unavailable');
          status.textContent = '本次讲解未能连接。';
        }
      } finally {
        if (explanationRequest === attempt) explanationRequest = null;
        button.disabled = false;
      }
    });
  }

  const examples = starters.querySelector('.guide-choices');
  if (compatible) {
    for (const entry of starterCards()) examples.append(choiceButton(entry, entry.question));
  } else {
    starters.replaceChildren(element('p', '当前控制台与操作说明版本不匹配，请刷新控制台。'));
    find('form').hidden = true;
  }
  find('form').addEventListener('submit', event => {
    event.preventDefault();
    if (!compatible || panel.hidden || expired()) return;
    const text = question.value.trim();
    if (!text) { question.focus(); return; }
    const view = document.querySelector('nav [data-view].active')?.dataset.view;
    present(text, knowledge.search(text, {view, previousId,roleName:presentation?.name}));
  });
  launcher.addEventListener('click', () => panel.hidden ? open() : clearPanel(true));
  find('close').addEventListener('click', () => clearPanel(true));
  function toggleReview() {
    if (panel.hidden || expired()) return;
    setReview(!root.dataset.guideReview);
    scroll.scrollTop = scroll.scrollHeight;
    find('review').focus({preventScroll:true});
    touchPanel();
  }
  find('review').addEventListener('click',toggleReview);
  turns.addEventListener('dblclick',event => {
    if (!root.dataset.guideReview && event.target.closest('.guide-answer') &&
        !event.target.closest('button,a,input,summary,details')) toggleReview();
  });

  const size = find('size');
  function resizeChat(width,height) {
    const rect = panel.getBoundingClientRect();
    const edge = root.classList.contains('guide-on-left') ? rect.left : document.documentElement.clientWidth-rect.right;
    const widthLimit = document.documentElement.clientWidth-Math.max(0,edge)*2;
    const maxHeight = Math.max(120,rect.bottom-8);
    panel.style.setProperty('--guide-review-width', Math.min(widthLimit, Math.max(300,width))+'px');
    panel.style.setProperty('--guide-review-height', Math.min(maxHeight, Math.max(220,height))+'px');
  }
  size.addEventListener('click',event => {
    if (afterDrag && event.detail) { afterDrag=false; return; }
    const rect = panel.getBoundingClientRect();
    const large = Object.hasOwn(size.dataset,'large');
    if (large) { delete size.dataset.large; resizeChat(440,Math.min(510,rect.bottom-8)); }
    else { size.dataset.large=''; resizeChat(610,640); }
  });
  size.addEventListener('keydown',event => {
    const delta={ArrowRight:[24,0],ArrowLeft:[-24,0],ArrowUp:[0,24],ArrowDown:[0,-24]}[event.key];
    if (!delta || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const rect=panel.getBoundingClientRect();
    resizeChat(rect.width+delta[0],rect.height+delta[1]);
  });
  size.addEventListener('pointerdown',event => {
    if (!event.isPrimary || event.button!==0) return;
    const {width,height}=panel.getBoundingClientRect();
    gesture={id:event.pointerId,x:event.clientX,y:event.clientY,width,height,side:root.classList.contains('guide-on-left')?1:-1};
    afterDrag=false;
    size.setPointerCapture(event.pointerId);
  });
  size.addEventListener('pointermove',event => {
    if (gesture?.id!==event.pointerId) return;
    const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
    if (!afterDrag && Math.hypot(dx,dy)<4) return;
    afterDrag=true;
    resizeChat(gesture.width+gesture.side*dx,gesture.height-dy);
  });
  size.addEventListener('lostpointercapture',() => { gesture=null; });
  find('dock').addEventListener('click', event => {
    stage?.resetPosition();
    const left = root.classList.toggle('guide-on-left');
    skin?.refresh();
    event.currentTarget.textContent = left ? '移到右侧' : '移到左侧';
  });
  find('hide').hidden = !restore;
  find('hide').addEventListener('click', () => {
    userHidLauncher = true;
    clearPanel(false);
    restore.focus({preventScroll:true});
  });
  restore?.addEventListener('click', open);
  document.addEventListener('social-view-changed', positionGuide);
  positionGuide();
  question.addEventListener('input', () => skin?.setState('listening'));
  panel.addEventListener('input', touchPanel);
  panel.addEventListener('click', touchPanel);
  panel.addEventListener('focusin', touchPanel);
  root.addEventListener('keydown', event => {
    if (!panel.hidden && event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      if (root.dataset.guideReview) toggleReview();
      else clearPanel(true);
    } else touchPanel();
  });
  document.addEventListener('guide-owner-changed', () => clearPanel(false));
  window.addEventListener('pagehide', () => clearPanel(false));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) expired(); });
})();
