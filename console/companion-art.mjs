import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';

// The same named exports are used for the bundled and administrator-installed
// skins. Model projects, scripts and the parent collection have no HTTP routes.
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const files = new Map([
  ...['badges.jpg','engineer.jpg','beacon.jpg','chart.jpg','harbor.jpg','studio.jpg','cinema.jpg','stickers.jpg','friends.jpg','album.jpg','study.jpg','seaside.jpg','morning.jpg','noon.jpg','evening.jpg','night.jpg'].map(name=>[
    '/art/companion/'+name, {name, type:'image/jpeg', magic:Buffer.from([255,216,255]), limit:512*1024, banner:true}
  ]),
  ['/art/companion/neutral.png', {name:'neutral.png', type:'image/png', magic:png, limit:2*1024*1024}],
  ['/art/companion/atlas.png', {name:'atlas.png', type:'image/png', magic:png, limit:4*1024*1024}],
  ['/art/companion/expression-poses.png', {name:'expression-poses.png', type:'image/png', magic:png, limit:1024*1024, size:[286,382]}],
  ['/art/companion/wry-glints.png', {name:'wry-glints.png', type:'image/png', magic:png, limit:8192, size:[143,191], mask:true}],
  ['/art/companion/idle-play.png', {name:'idle-play.png', type:'image/png', magic:png, limit:256*1024, size:[143,191], clip:true}],
  ['/art/companion/idle-play-alt.png', {name:'idle-play-alt.png', type:'image/png', magic:png, limit:256*1024, size:[143,191], clip:true}],
  ['/art/companion/geometry.json', {name:'geometry.json.gz', type:'application/json', magic:Buffer.from([31,139,8]), limit:4*1024*1024}],
]);
const portrait = files.get('/art/companion/neutral.png');
const expressions = files.get('/art/companion/expression-poses.png');
const glints = files.get('/art/companion/wry-glints.png');
const idlePlay = files.get('/art/companion/idle-play.png');
const idlePlayAlt = files.get('/art/companion/idle-play-alt.png');

function displayPng(data, clip) {
  if (data[24]!==8 || data[25]!==6) return false;
  const allowed=clip?['IHDR','acTL','fcTL','fdAT','IDAT','IEND']:['IHDR','PLTE','IDAT','IEND'];
  let pixels=false, declared=0, frames=0, seconds=0;
  for (let offset=8;offset+12<=data.length;) {
    const length=data.readUInt32BE(offset),type=data.toString('latin1',offset+4,offset+8);
    if (!allowed.includes(type) || offset+length+12>data.length || type==='IHDR' && offset!==8) return false;
    if (type==='acTL') {
      if (length!==8 || pixels || declared || data.readUInt32BE(offset+12)!==1) return false;
      declared=data.readUInt32BE(offset+8);
      if (declared<2 || declared>48) return false;
    }
    if (type==='fcTL') {
      if (!declared || length!==26 || ++frames>declared) return false;
      const width=data.readUInt32BE(offset+12),height=data.readUInt32BE(offset+16);
      if (!width || !height || width+data.readUInt32BE(offset+20)>143 || height+data.readUInt32BE(offset+24)>191) return false;
      const delay=data.readUInt16BE(offset+28)/(data.readUInt16BE(offset+30)||100);
      if (delay<.01) return false;
      seconds+=delay;
    }
    offset+=length+12;
    if(type==='IDAT') pixels=true;
    if(type==='IEND') return length===0 && offset===data.length && pixels && (!clip || frames===declared && seconds>=3 && seconds<=7.001);
  }
  return false;
}

export function companionArt(adminRoot) {
  const local = path.resolve(adminRoot, 'companion-art', 'active');
  const bundled = path.join(import.meta.dirname, 'assets', 'bundled-companion');
  function currentDirectory() {
    // A partial or damaged custom install must never borrow another skin's
    // pose or atlas. Resolve the choice once per descriptor / HTTP request.
    try {
      return fs.lstatSync(local, {throwIfNoEntry:false}) ? local : bundled;
    } catch {
      return local;
    }
  }
  function open(active, spec) {
    const file = path.join(active, spec.name);
    let fd;
    try {
      if (path.relative(file, fs.realpathSync.native(file))) return null;
      const before = fs.lstatSync(file);
      if (!before.isFile() || before.nlink !== 1) return null;
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      const stat = fs.fstatSync(fd);
      if (stat.ino !== before.ino || stat.dev !== before.dev || !stat.isFile() ||
          stat.nlink !== 1 || stat.size <= spec.magic.length || stat.size > spec.limit) return null;
      const header = Buffer.alloc(spec.magic.length);
      if (fs.readSync(fd, header, 0, header.length, 0) !== header.length || !header.equals(spec.magic)) return null;
      if (spec.size) {
        const ihdr = Buffer.alloc(16);
        if (fs.readSync(fd, ihdr, 0, 16, 8) !== 16 || ihdr.readUInt32BE(0) !== 13 ||
            ihdr.toString('ascii',4,8) !== 'IHDR' || ihdr.readUInt32BE(8) !== spec.size[0] || ihdr.readUInt32BE(12) !== spec.size[1]) return null;
      }
      if (spec.mask || spec.clip) {
        const data=Buffer.alloc(stat.size);
        if (fs.readSync(fd,data,0,data.length,0)!==data.length || !displayPng(data,spec.clip)) return null;
      }
      const held = fd;
      fd = undefined;
      return {fd:held, size:stat.size};
    } catch {
      return null;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  function enabled(active, spec = portrait) {
    const file = open(active, spec);
    if (!file) return false;
    fs.closeSync(file.fd);
    return true;
  }
  return {
    descriptor() {
      const active = currentDirectory();
      if (!enabled(active)) return null;
      const result = {format:'sampled-mesh-v1'};
      if (enabled(active, idlePlay)) {
        result.idlePlay=true;
        if (enabled(active, idlePlayAlt)) result.idlePlayAlt=true;
      }
      if (enabled(active, expressions)) {
        result.expressions = 'poses-v1';
        if (enabled(active, glints)) result.wryGlints=true;
      }
      return result;
    },
    send(route, req, res) {
      const spec = files.get(route);
      if (!spec) return false;
      const banner = spec.banner;
      const active = banner ? bundled : currentDirectory();
      if (!banner && spec !== portrait && !enabled(active) || spec===glints && !enabled(active, expressions) ||
          spec===idlePlayAlt && !enabled(active, idlePlay)) return false;
      const file = open(active, spec);
      if (!file) return false;
      const headers = {'content-type':spec.type, 'content-length':file.size, 'cross-origin-resource-policy':'same-origin'};
      if (spec.type === 'application/json') {
        headers.vary = 'Accept-Encoding';
        const gzip = /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers['accept-encoding'] ?? '');
        if (!gzip) {
          try {
            const content = gunzipSync(fs.readFileSync(file.fd), {maxOutputLength:16*1024*1024});
            headers['content-length'] = content.length;
            res.writeHead(200, headers);
            res.end(req.method === 'HEAD' ? undefined : content);
            return true;
          } catch {
            return false;
          } finally {
            fs.closeSync(file.fd);
          }
        }
        headers['content-encoding'] = 'gzip';
      }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        fs.closeSync(file.fd);
        res.end();
      } else {
        const stream = fs.createReadStream(null, {fd:file.fd, start:0, end:file.size-1, autoClose:true});
        stream.on('error', () => res.destroy());
        res.once('close', () => stream.destroy());
        stream.pipe(res);
      }
      return true;
    },
  };
}
