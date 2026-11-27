// The handbook generator emits headings, paragraphs, lists and fenced examples.
// Only these blocks and two inline marks become HTML. All content remains text.
const entities = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'};
const escape = text => text.replace(/[&<>"']/g, c => entities[c]);

function inline(text) {
  return escape(text).replace(/`([^`\n]+)`|\*\*([^*\n]+)\*\*/g, (_, code, strong) =>
    code === undefined ? '<strong>'+strong+'</strong>' : '<code>'+code+'</code>');
}

export function handbookHtml(markdown) {
  const blocks = [], contents = [], paragraph = [];
  let list = '', code = null, title = '', section = 0;
  function closeParagraph() {
    if (paragraph.length) blocks.push('<p>'+paragraph.splice(0).map(inline).join(' ')+'</p>');
  }
  function closeList() {
    if (list) blocks.push('</'+list+'>');
    list = '';
  }
  function closeCode() {
    blocks.push('<pre><code>'+escape(code.join('\n'))+'</code></pre>');
    code = null;
  }

  for (const line of markdown.replace(/^\uFEFF/,'').split(/\r?\n/)) {
    if (code !== null) {
      if (/^```\s*$/.test(line)) closeCode();
      else code.push(line);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    const item = /^\s*(-|\d+\.)\s+(.+)$/.exec(line);
    if (item) {
      closeParagraph();
      const kind = item[1] === '-' ? 'ul' : 'ol';
      if (list !== kind) { closeList(); blocks.push('<'+kind+'>'); list=kind; }
      blocks.push('<li>'+inline(item[2])+'</li>');
      continue;
    }
    closeList();
    if (!line.trim()) { closeParagraph(); continue; }
    if (/^```[\w-]*\s*$/.test(line)) { closeParagraph(); code=[]; continue; }
    if (!heading) { paragraph.push(line.trim()); continue; }
    closeParagraph();
    const level=heading[1].length, label=heading[2], anchor='section-'+(++section);
    if (level===1 && !title) title=label;
    if (level===2) contents.push('<li><a href="#'+anchor+'">'+inline(label)+'</a></li>');
    blocks.push('<h'+level+' id="'+anchor+'">'+inline(label)+'</h'+level+'>');
  }
  closeParagraph(); closeList();
  if (code !== null) closeCode();
  const nav = contents.length ? '<nav aria-label="本页目录"><ul>'+contents.join('')+'</ul></nav>' : '';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+
    escape(title || '控制台向导知识库')+'</title><link rel="stylesheet" href="/companion-guide.css"></head><body class="guide-handbook"><main>'+
    '<p>按 <kbd>Ctrl</kbd> + <kbd>F</kbd> 可查找功能、控件名称或常见问法。</p>'+nav+blocks.join('\n')+'</main></body></html>';
}
