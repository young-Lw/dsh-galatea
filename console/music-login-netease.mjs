// Narrow NetEase account bridge. No browser cookies, SDK globals, logs or credential files.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import {createRequire} from 'node:module';

const ORIGIN='https://music.163.com', EAPI='https://interfacepc.music.163.com';
const QR_KEY='/api/login/qrcode/unikey', QR_CHECK='/api/login/qrcode/client/login';
const ACCOUNT='/api/w/nuser/account/get';
const MUSIC_ROUTES=['/api/search/get','/api/v3/song/detail','/api/song/enhance/player/url/v1'];
const ROUTES=new Set([...MUSIC_ROUTES.map(p=>ORIGIN+p),EAPI+QR_KEY.replace('/api/','/eapi/'),EAPI+QR_CHECK.replace('/api/','/eapi/'),ORIGIN+ACCOUNT.replace('/api/','/weapi/')]);
const COOKIE_NAMES=new Set(['MUSIC_U','MUSIC_A','__csrf','NMTID']);
const PNG=Buffer.from([137,80,78,71,13,10,26,10]);
const error=(code='ACCOUNT_UNAVAILABLE')=>Object.assign(new Error({ACCOUNT_EXPIRED:'网易云登录已失效，请重新扫码',ACCOUNT_TIMEOUT:'网易云账号请求超时，请稍后再试',ACCOUNT_RATE_LIMITED:'网易云请求暂时过于频繁',ACCOUNT_SETUP_REQUIRED:'网易云二维码组件未安装',ACCOUNT_UNAVAILABLE:'网易云账号服务暂不可用'}[code]??'网易云账号请求无效'),{code});
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const SAFE_ERRORS=new Set(['ACCOUNT_TIMEOUT','ACCOUNT_RATE_LIMITED','ACCOUNT_SETUP_REQUIRED']);
const publicV4=ip=>{
  if(net.isIP(ip)!==4)return false;
  const [a,b,c]=ip.split('.').map(Number);
  return ![0,10,127].includes(a)&&a<224&&!(a===100&&b>=64&&b<=127)&&!(a===169&&b===254)&&
    !(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0||b===2))&&
    !(a===198&&(b===18||b===19||(b===51&&c===100)))&&!(a===203&&b===0&&c===113);
};

// All answers must be public. The socket reuses this lookup result and still verifies TLS hostname.
export function createNetEaseAccountTransport({lookup=dns.lookup,request=https.request}={}){
  return async(url,options={})=>{
    if(!ROUTES.has(url)||options.method!=='POST'||typeof options.body!=='string'||Buffer.byteLength(options.body)>24576)throw error();
    const target=new URL(url);
    const deadline=Date.now()+18000;let addresses,dnsTimer;
    try{addresses=await Promise.race([lookup(target.hostname,{family:4,all:true}),new Promise((_,reject)=>{dnsTimer=setTimeout(()=>reject(error('ACCOUNT_TIMEOUT')),18000);})]);}
    catch(e){throw error(e?.code==='ACCOUNT_TIMEOUT'?'ACCOUNT_TIMEOUT':undefined);}finally{clearTimeout(dnsTimer);}
    if(!Array.isArray(addresses)||!addresses.length||addresses.length>16||addresses.some(x=>x.family!==4||!publicV4(x.address)))throw error();
    return new Promise((resolve,reject)=>{
      let done=false,timer,req;
      const finish=(failure,value)=>{if(done)return;done=true;clearTimeout(timer);failure?reject(failure):resolve(value);};
      try{
        req=request(target,{method:'POST',headers:{...options.headers,'Content-Length':Buffer.byteLength(options.body),'Accept-Encoding':'identity'},
          agent:false,rejectUnauthorized:true,servername:target.hostname,family:4,autoSelectFamily:false,
          lookup:(_host,opts,callback)=>opts.all?callback(null,[addresses[0]]):callback(null,addresses[0].address,4)},res=>{
          if(res.statusCode===429){res.resume();return finish(error('ACCOUNT_RATE_LIMITED'));}
          if(res.statusCode===401){res.resume();return finish(null,{status:401,body:{code:401},setCookies:[]});}
          if(res.statusCode!==200||res.headers['content-encoding']&&res.headers['content-encoding']!=='identity'){res.resume();return finish(error());}
          let size=0;const chunks=[];
          res.on('data',chunk=>{size+=chunk.length;if(size>2*1024*1024){finish(error());res.destroy();req.destroy();}else chunks.push(chunk);});
          res.on('error',()=>finish(error()));
          res.on('end',()=>{
            if(done)return;
            try{const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!object(body))throw Error();
              const cookies=res.headers['set-cookie']??[];
              if(!Array.isArray(cookies)||cookies.length>40||cookies.some(c=>typeof c!=='string'||c.length>8192))throw Error();
              finish(null,{status:200,body,setCookies:cookies});
            }catch{finish(error());}
          });
        });
        timer=setTimeout(()=>{finish(error('ACCOUNT_TIMEOUT'));req.destroy();},Math.max(1,deadline-Date.now()));
        req.on('error',()=>finish(error()));req.end(options.body);
      }catch{req?.destroy();finish(error());}
    });
  };
}

function cookiesValid(cookies,{authorized=false}={}){
  return object(cookies)&&Object.keys(cookies).length<=COOKIE_NAMES.size&&
    Object.entries(cookies).every(([key,value])=>COOKIE_NAMES.has(key)&&typeof value==='string'&&value.length>0&&value.length<=8192&&/^[\x21-\x7e]+$/.test(value)&&!/[;,]/.test(value))&&
    (!authorized||typeof cookies.MUSIC_U==='string');
}
function cookieUpdates(previous,lines){
  const result={...previous};
  if(!Array.isArray(lines)||lines.length>40)throw error();
  for(const line of lines){
    if(typeof line!=='string'||line.length>8192||/[\r\n]/.test(line))throw error();
    const parts=line.split(';'),first=parts.shift(),pos=first.indexOf('=');
    if(pos<1)continue;
    const name=first.slice(0,pos).trim(),value=first.slice(pos+1).trim();
    if(!COOKIE_NAMES.has(name))continue;
    const attrs=new Map(parts.map(p=>{const i=p.indexOf('=');return i<0?[p.trim().toLowerCase(),'']:[p.slice(0,i).trim().toLowerCase(),p.slice(i+1).trim()];}));
    if(attrs.has('domain')&&!['music.163.com','interfacepc.music.163.com'].includes(attrs.get('domain').replace(/^\./,'').toLowerCase()))throw error();
    if(!value||Number(attrs.get('max-age'))===0)delete result[name];else result[name]=value;
  }
  if(!cookiesValid(result))throw error();
  return result;
}
const cookieHeader=cookies=>Object.entries(cookies).map(([key,value])=>key+'='+value).join('; ');
const standardHeaders={'Content-Type':'application/x-www-form-urlencoded','Referer':ORIGIN+'/',
  'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36'};
function aes(text,key,iv,encoding){const cipher=crypto.createCipheriv(iv?'aes-128-cbc':'aes-128-ecb',Buffer.from(key),iv?Buffer.from(iv):null);return Buffer.concat([cipher.update(text,'utf8'),cipher.final()]).toString(encoding);}
function eapi(route,fields,cookies,deviceId,now){
  const header={os:'pc',osver:'Microsoft-Windows-10-Professional-build-19045-64bit',appver:'3.1.17.204416',channel:'netease',deviceId,
    versioncode:'140',mobilename:'',buildver:String(Math.floor(now/1000)),resolution:'1920x1080',__csrf:cookies.__csrf??'',requestId:now+'_'+crypto.randomInt(10000).toString().padStart(4,'0'),...cookies};
  const text=JSON.stringify({...fields,e_r:false,header}),digest=crypto.createHash('md5').update('nobody'+route+'use'+text+'md5forencrypt').digest('hex');
  return {url:EAPI+route.replace('/api/','/eapi/'),body:new URLSearchParams({params:aes(route+'-36cd479b6b5-'+text+'-36cd479b6b5-'+digest,'e82ckenh8dichen8',null,'hex').toUpperCase()}).toString(),headers:{...standardHeaders,Cookie:cookieHeader(header)}};
}
const publicKey='-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB\n-----END PUBLIC KEY-----';
function weapi(fields,cookies){
  const secret=crypto.randomBytes(12).toString('hex').slice(0,16),first=aes(JSON.stringify({...fields,e_r:false,csrf_token:cookies.__csrf??''}),'0CoJUm6Qyw8W8jud','0102030405060708','base64');
  const padded=Buffer.alloc(128);Buffer.from([...secret].reverse().join('')).copy(padded,112);
  return new URLSearchParams({params:aes(first,secret,'0102030405060708','base64'),encSecKey:crypto.publicEncrypt({key:publicKey,padding:crypto.constants.RSA_NO_PADDING},padded).toString('hex')}).toString();
}
function validCredential(value){return object(value)&&value.version===1&&value.provider==='netease'&&typeof value.deviceId==='string'&&/^[a-f0-9]{32}$/.test(value.deviceId)&&cookiesValid(value.cookies,{authorized:true});}
function validSession(s){return object(s)&&s.version===1&&typeof s.key==='string'&&/^[a-zA-Z0-9_-]{8,256}$/.test(s.key)&&typeof s.deviceId==='string'&&/^[a-f0-9]{32}$/.test(s.deviceId)&&Number.isSafeInteger(s.expiresAt)&&cookiesValid(s.cookies);}
const validId=n=>Number.isSafeInteger(n)&&n>0&&n<=999999999999999;
function catalogRequest(url,options){
  const route=MUSIC_ROUTES.find(p=>url===ORIGIN+p);
  if(!route||!object(options)||options.method!=='POST'||typeof options.body!=='string'||Buffer.byteLength(options.body)>2048)throw error();
  if(options.headers!==undefined&&(!object(options.headers)||Object.entries(options.headers).some(([key,value])=>!['content-type','referer'].includes(key.toLowerCase())||typeof value!=='string'||/[\r\n]/.test(value))))throw error();
  const fields=new URLSearchParams(options.body),keys=[...fields.keys()];
  if(new Set(keys).size!==keys.length)throw error();
  const exact=list=>keys.length===list.length&&list.every(k=>fields.has(k));
  try{
    if(route===MUSIC_ROUTES[0]){
      const query=fields.get('s');
      if(!exact(['s','type','limit','offset'])||!query?.trim()||query.length>90||/[\p{C}<>:"/\\]/u.test(query)||fields.get('type')!=='1'||fields.get('limit')!=='8'||fields.get('offset')!=='0')throw Error();
    }else if(route===MUSIC_ROUTES[1]){
      const ids=JSON.parse(fields.get('c'));
      if(!exact(['c'])||!Array.isArray(ids)||ids.length!==1||!object(ids[0])||Object.keys(ids[0]).length!==1||!validId(ids[0].id))throw Error();
    }else{
      const ids=JSON.parse(fields.get('ids'));
      if(!exact(['ids','level','encodeType'])||!Array.isArray(ids)||ids.length!==1||!validId(ids[0])||fields.get('level')!=='standard'||fields.get('encodeType')!=='mp3')throw Error();
    }
  }catch{throw error();}
  return route;
}

export function createNetEaseLoginBackend({admin,request=createNetEaseAccountTransport(),encodeQr,now=Date.now}={}){
  let qrEncoder=encodeQr;
  const encoder=()=>{
    if(qrEncoder)return qrEncoder;
    try{
      if(typeof admin!=='string'||!path.isAbsolute(admin))throw Error();
      const directory=path.join(admin,'external-engines','music-accounts','netease-node'),req=createRequire(path.join(directory,'package.json'));
      const qr=req(path.join(directory,'node_modules','qrcode'));qrEncoder=url=>qr.toBuffer(url,{type:'png',width:256,margin:2,errorCorrectionLevel:'M'});return qrEncoder;
    }catch{throw error('ACCOUNT_SETUP_REQUIRED');}
  };
  const call=async(url,body,headers)=>{
    try{
      const result=await request(url,{method:'POST',body,headers});
      if(!object(result)||!object(result.body)||![200,401].includes(result.status))throw Error();
      return result;
    }catch(e){throw error(SAFE_ERRORS.has(e?.code)?e.code:undefined);}
  };
  const encrypted=async(route,fields,cookies,deviceId)=>{const input=eapi(route,fields,cookies,deviceId,now());return call(input.url,input.body,input.headers);};
  return {
    async start(){
      const render=encoder(),deviceId=crypto.randomBytes(16).toString('hex');
      const response=await encrypted(QR_KEY,{type:3},{},deviceId);
      const key=response.body.unikey;
      if(response.body.code!==200||typeof key!=='string'||!(/^[a-zA-Z0-9_-]{8,256}$/).test(key))throw error();
      const expiresAt=now()+180000,cookies=cookieUpdates({},response.setCookies??[]);
      let qrPng;try{qrPng=await render(ORIGIN+'/login?codekey='+encodeURIComponent(key));}catch{throw error();}
      if(!Buffer.isBuffer(qrPng)||qrPng.length>256*1024||!qrPng.subarray(0,8).equals(PNG))throw error();
      return {session:{version:1,key,deviceId,cookies,expiresAt},qrPng,expiresAt};
    },
    async poll(session){
      if(!validSession(session)||session.expiresAt<=now())return {state:'expired'};
      const response=await encrypted(QR_CHECK,{key:session.key,type:3},session.cookies,session.deviceId);
      const code=Number(response.body.code);
      if(code===800)return {state:'expired'};
      if(![801,802,803].includes(code))throw error();
      const cookies=cookieUpdates(session.cookies,response.setCookies??[]);
      session.cookies=cookies;
      if(code!==803)return {state:code===801?'waiting':'confirm'};
      if(!cookiesValid(cookies,{authorized:true}))throw error();
      return {state:'authorized',credential:{version:1,provider:'netease',deviceId:session.deviceId,cookies:{...cookies}}};
    },
    async check(credential){
      if(!validCredential(credential))return {state:'expired'};
      const response=await call(ORIGIN+ACCOUNT.replace('/api/','/weapi/'),weapi({},credential.cookies),{...standardHeaders,Cookie:cookieHeader(credential.cookies)});
      if(response.status===401||[301,401].includes(Number(response.body.code)))return {state:'expired'};
      if(response.body.code!==200)throw error();
      const id=response.body.account?.id??response.body.profile?.userId;
      if(response.body.account===null&&response.body.profile===null)return {state:'expired'};
      if(!/^\d{1,20}$/.test(String(id??''))||String(id)==='0')throw error();
      return {state:'connected',accountLabel:'网易云 · ****'+String(id).slice(-4)};
    },
    async requestJson(url,options,credential){
      catalogRequest(url,options);
      if(!validCredential(credential))throw error('ACCOUNT_EXPIRED');
      const result=await call(url,options.body,{...standardHeaders,Cookie:cookieHeader(credential.cookies)});
      if(result.status===401||[301,401].includes(Number(result.body.code))||Array.isArray(result.body.data)&&result.body.data.some(x=>[301,401].includes(Number(x?.code))))throw error('ACCOUNT_EXPIRED');
      return result.body;
    },
  };
}
