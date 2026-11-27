// This function is injected into the browser's isolated extension world.
// Keep every dependency within its body so scripting.executeScript can serialize it.
export function collectVisiblePage(mode, limit, visual = false) {
  const clean = text => String(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  const width = Math.min(innerWidth, document.documentElement.clientWidth);
  const height = Math.min(innerHeight, document.documentElement.clientHeight);
  const selection = getSelection();
  const selectedRange = mode === 'selection' && selection?.rangeCount && !selection.isCollapsed
    ? selection.getRangeAt(0) : null;
  if (mode === 'selection' && !selectedRange) return { code: 'SELECT_TEXT' };

  function visibleRect(rect, element) {
    if (rect.width <= 0 || rect.height <= 0 || rect.top < 0 || rect.left < 0 ||
        rect.bottom > height || rect.right > width) return false;
    const x = (rect.left + rect.right) / 2;
    const y = (rect.top + rect.bottom) / 2;
    let hit = document.elementFromPoint(x, y);
    const owned = globalThis.__galateaOwnedHosts;
    if (owned && hit && owned.has(hit)) hit = document.elementsFromPoint(x,y).find(el => !owned.has(el));
    return hit && (hit === element || element.contains(hit));
  }

  function excluded(element) {
    const host = globalThis.__galateaPageCompanion?.host;
    if (host && host.contains(element)) return true;
    return element.closest([
      'script', 'style', 'template', 'noscript', 'iframe', 'object', 'embed',
      'input', 'textarea', 'select', '[contenteditable]:not([contenteditable="false"])',
      '[hidden]', '[inert]', '[aria-hidden="true"]',
      'nav', '[role="navigation"]',
    ].join(','));
  }

  const passInputs = [...document.querySelectorAll('input[type="password"]')].slice(0, 20);
  if (passInputs.some(el => [...el.getClientRects()].some(rect => visibleRect(rect, el)))) {
    return { code: 'PAGE_BLOCKED', reason: 'sensitive_field' };
  }
  if (visual) {
    const guarded = document.querySelectorAll([
      'iframe', 'input[type="password"]', 'input[autocomplete="one-time-code"]', 'input[autocomplete^="cc-"]',
      '[data-sitekey]', '[contenteditable]:not([contenteditable="false"])',
    ].join(','));
    const emptyIdleEditor = element => element.matches?.('[contenteditable]:not([contenteditable="false"])') &&
      !element.matches('iframe,input,[data-sitekey]') &&
      !element.contains(document.activeElement) &&
      !clean(element.textContent ?? '') &&
      !element.querySelector('img,svg,canvas,video,audio,iframe,object,embed,input,textarea,select');
    if (guarded.length > 120) return { code: 'SCREENSHOT_BLOCKED' };
    const blocked = [...guarded].find(element => !emptyIdleEditor(element) &&
      (!element.checkVisibility || element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) &&
      [...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0 &&
        rect.bottom > 0 && rect.right > 0 && rect.top < height && rect.left < width));
    if (blocked) {
      const reason = blocked.matches?.('iframe') ? 'embedded_frame' :
        blocked.matches?.('[contenteditable]:not([contenteditable="false"])') ? 'editing' : 'sensitive_field';
      return { code: 'SCREENSHOT_BLOCKED', reason };
    }
  }
  if (!document.body || width < 1 || height < 1) return { code: 'PAGE_EMPTY' };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const lines = [];
  let lastBlock;
  let lastMarked = false;
  let chars = 0;
  let rangeChecks = 0;
  let truncated = false;
  function withinViewport(node, start, end) {
    if (++rangeChecks > 4500) return false;
    range.setStart(node, start);
    range.setEnd(node, end);
    const rectangles = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    return rectangles.length > 0 && rectangles.every(rect => visibleRect(rect, node.parentElement));
  }

  function visibleText(node, start, end) {
    const value = node.data.slice(start, end);
    if (withinViewport(node, start, end)) return clean(value);
    // Keep only fully visible words or short non-space fragments if the text spans
    // lines outside the viewport. Ellipses mark gaps between non-adjacent parts.
    const chunks = [];
    let previousEnd = 0;
    for (const match of value.matchAll(/\S{1,16}/gu)) {
      if (rangeChecks >= 4500) break;
      if (!withinViewport(node, start + match.index, start + match.index + match[0].length)) continue;
      const gap = value.slice(previousEnd, match.index);
      if (gap.trim()) chunks.push(' … ');
      else if (gap) chunks.push(' ');
      chunks.push(match[0]);
      previousEnd = match.index + match[0].length;
    }
    if (chunks.length && value.slice(previousEnd).trim()) chunks.push(' …');
    return clean(chunks.join(''));
  }

  for (let count = 0, node; (node = walker.nextNode()); count++) {
    if (count >= 12000 || rangeChecks >= 4500) { truncated = true; break; }
    const element = node.parentElement;
    if (!element || !node.data.trim() || excluded(element)) continue;
    if (selectedRange && !selectedRange.intersectsNode(node)) continue;
    if (![...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0 &&
        rect.bottom > 0 && rect.right > 0 && rect.top < height && rect.left < width)) continue;
    if (element.checkVisibility) {
      if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    } else {
      let invisible = false;
      for (let current = element; current; current = current.parentElement) {
        const style = getComputedStyle(current);
        if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0 ||
            style.contentVisibility === 'hidden') { invisible = true; break; }
      }
      if (invisible) continue;
    }
    const start = selectedRange?.startContainer === node ? selectedRange.startOffset : 0;
    const selectionEnd = selectedRange?.endContainer === node ? selectedRange.endOffset : node.length;
    const end = Math.min(selectionEnd, start + 12000);
    if (end <= start) continue;
    const content = visibleText(node, start, end);
    if (!content) continue;

    const marked = Boolean(element.closest('[aria-selected="true"],[aria-checked="true"],[aria-pressed="true"]'));
    const block = element.closest('h1,h2,h3,h4,h5,h6,p,li,td,th,dt,dd,button,div,section,article,[role="radio"],[role="option"]') ?? element;
    if (block === lastBlock && marked === lastMarked) {
      lines[lines.length - 1] += ' ' + content;
      chars += content.length + 1;
    } else {
      const line = marked ? '【页面标为已选】' + content : content;
      lines.push(line);
      chars += line.length + 1;
      lastBlock = block;
      lastMarked = marked;
    }
    if (chars > limit || end < selectionEnd) { truncated = true; break; }
  }
  const text = lines.join('\n').slice(0, limit).replace(/[\ud800-\udbff]$/, '').trimEnd();
  if (!text && mode === 'selection') return { code: 'SELECT_TEXT' };
  return {
    href: location.href,
    title: clean(document.title).slice(0, 180).replace(/[\ud800-\udbff]$/, ''),
    text,
    truncated,
    viewport: [width, height, scrollX, scrollY, devicePixelRatio, globalThis.visualViewport?.scale ?? 1],
  };
}

export function safePageUrl(raw) {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[') ||
        /(?:^|\.)(?:localhost|local|internal|lan|test|home|onion|invalid)$/.test(host)) return null;
    const pathname = decodeURIComponent(url.pathname);
    const sensitive = /(?:^|[^\p{L}\p{N}])(?:login|log-in|signin|sign-in|signon|auth|oauth|passport|account|profile|checkout|orders?|payments?|cashier|address(?:es)?|alipay|buy-now|trade)(?=$|[^\p{L}\p{N}])/iu;
    const privateTaobao = /^(?:i|my|buyertrade|trade|login|passport|member)\.(?:taobao|tmall)\.com$/i;
    if (sensitive.test(host) || sensitive.test(pathname) || privateTaobao.test(host) ||
        /(?:登录|下单|订单|支付|收货地址)/.test(pathname) ||
        [...url.searchParams].some(([name, value]) => /^(?:action|route|view|page|tab)$/i.test(name) && sensitive.test(value))) {
      return null;
    }
    url.search = '';
    url.hash = '';
    return url.href.length <= 1024 ? url.href : null;
  } catch {
    return null;
  }
}

export function pixelCrop(sourceWidth, sourceHeight, edges) {
  const { left, top, right, bottom } = edges;
  if (![left, top, right, bottom].every(Number.isFinite) || left < 0 || top < 0 ||
      right > 100 || bottom > 100 || right <= left || bottom <= top) return null;
  const x = Math.floor(sourceWidth * left / 100);
  const y = Math.floor(sourceHeight * top / 100);
  const width = Math.ceil(sourceWidth * right / 100) - x;
  const height = Math.ceil(sourceHeight * bottom / 100) - y;
  if (width <= 0 || height <= 0) return null;
  const scale = Math.min(1, 1280 / Math.max(width, height));
  return { x, y, width, height, outputWidth: Math.max(1, Math.floor(width * scale)),
    outputHeight: Math.max(1, Math.floor(height * scale)) };
}
