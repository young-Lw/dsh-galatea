// A bounded XML subset for RSS 2.0 and Atom 1.0. Nothing in the document
// resolves a resource. Unsupported XML must fail the check rather than replace
// a previously good subscription snapshot with an empty or partial one.
const XML = 'http://www.w3.org/XML/1998/namespace';
const XMLNS = 'http://www.w3.org/2000/xmlns/';
const name = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/;
const invalid = () => { throw Object.assign(Error('unreadable'),{code:'unreadable'}); };
const limit = () => { throw Object.assign(Error('too_large'),{code:'too_large'}); };
const validChar = n => n===9 || n===10 || n===13 || n>=32 && n<=0xd7ff ||
  n>=0xe000 && n<=0xfffd || n>=0x10000 && n<=0x10ffff;
function entities(raw) {
  return raw.replace(/&(?:([A-Za-z]+)|#(\d{1,8})|#x([a-f\d]{1,7}));|&/giu,(match,word,dec,hex)=>{
    if(word) {
      const map={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
      if(Object.hasOwn(map,word))return map[word];
    } else if (dec || hex) {
      const n=dec?Number(dec):Number.parseInt(hex,16);
      if(validChar(n))return String.fromCodePoint(n);
    }
    return invalid();
  });
}
function splitName(q) {
  const colon=q.indexOf(':');
  return colon<0?['',q]:[q.slice(0,colon),q.slice(colon+1)];
}

export function feedXml(raw) {
  if(typeof raw!=='string' || !raw.trim() || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF\p{Cs}]/u.test(raw)) invalid();
  const xml=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n'),stack=[];
  let pos=0,root=null,count=0;
  const skipSpace=()=>{while(pos<xml.length && /[ \t\r\n]/.test(xml[pos]))pos++;};
  const readName=()=>{
    const m=name.exec(xml.slice(pos,pos+160));
    if(!m || m[0].length>120)invalid();
    pos+=m[0].length;
    return m[0];
  };
  const content=value=>{
    if(stack.length)stack.at(-1).children.push(value);
    else if(value.trim())invalid();
  };
  while(pos<xml.length) {
    if(xml[pos]!=='<'){
      const end=xml.indexOf('<',pos),to=end<0?xml.length:end,chunk=xml.slice(pos,to);
      if(chunk.includes(']]>'))invalid();
      content(entities(chunk));pos=to;continue;
    }
    if(xml.startsWith('<!--',pos)) {
      const end=xml.indexOf('-->',pos+4);
      if(end<0 || xml.slice(pos+4,end).includes('--'))invalid();
      pos=end+3;continue;
    }
    if(xml.startsWith('<![CDATA[',pos)) {
      const end=xml.indexOf(']]>',pos+9);
      if(!stack.length || end<0)invalid();
      content(xml.slice(pos+9,end));pos=end+3;continue;
    }
    if(xml.startsWith('<?',pos)) {
      const start=pos;pos+=2;const target=readName(),end=xml.indexOf('?>',pos);
      if(end<0 || target.toLowerCase()==='xml' && (start!==0 || target!=='xml' ||
        !/^\s+version\s*=\s*["']1\.0["'](?:\s+encoding\s*=\s*["'][A-Za-z][\w.-]*["'])?(?:\s+standalone\s*=\s*["'](?:yes|no)["'])?\s*$/u.test(xml.slice(pos,end))))invalid();
      pos=end+2;continue;
    }
    if(xml.startsWith('<!',pos))invalid(); // includes all DTDs and entity declarations
    if(xml.startsWith('</',pos)) {
      pos+=2;const q=readName();skipSpace();
      if(xml[pos++]!=='>' || stack.pop()?.q!==q)invalid();
      continue;
    }
    pos++;const q=readName(),attrs=new Map(),ns=Object.create(stack.at(-1)?.ns??null);
    ns.xml=XML;
    let closed=false;
    for(;;){
      const at=pos;skipSpace();
      if(xml.startsWith('/>',pos)){closed=true;pos+=2;break;}
      if(xml[pos]==='>'){pos++;break;}
      if(pos===at || attrs.size>=48)invalid();
      const key=readName();skipSpace();
      if(xml[pos++]!=='='||attrs.has(key))invalid();
      skipSpace();const quote=xml[pos++];if(quote!=="'" && quote!=='"')invalid();
      const end=xml.indexOf(quote,pos);
      if(end<0)invalid();
      const text=xml.slice(pos,end);if(text.includes('<'))invalid();
      const value=entities(text);attrs.set(key,value);pos=end+1;
      if(key==='xmlns' || key.startsWith('xmlns:')){
        const prefix=key==='xmlns'?'':key.slice(6);
        if(prefix==='xmlns' || prefix==='xml' && value!==XML || prefix!=='xml' && value===XML || value===XMLNS || prefix && !value)invalid();
        ns[prefix]=value;
      }
    }
    const [prefix,local]=splitName(q);
    if(prefix && !ns[prefix])invalid();
    const attributeNames=new Set();
    for(const attr of attrs.keys()){
      const [p,k]=splitName(attr);
      if(!p || p==='xmlns')continue;
      if(!ns[p] || attributeNames.has(ns[p]+' '+k))invalid();
      attributeNames.add(ns[p]+' '+k);
    }
    if(++count>16000 || stack.length>=40)limit();
    const node={q,local,uri:ns[prefix]??'',attrs,ns,children:[]};
    if(stack.length)stack.at(-1).children.push(node);
    else if(root)invalid();
    else root=node;
    if(!closed)stack.push(node);
  }
  if(stack.length || !root)invalid();
  return root;
}

export const elements=(node,uri,local)=>node.children.filter(n=>typeof n==='object' && n.uri===uri && n.local===local);
export const nodeText=node=>node?.children.map(n=>typeof n==='string'?n:nodeText(n)).join('')??'';
