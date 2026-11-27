// Cover metadata belongs to the selected release/video. These hosts are used
// only for images in the local workbench, never by the audio downloader.
const hosts = {
  qq: ['y.gtimg.cn'],
  netease: ['p1.music.126.net', 'p2.music.126.net'],
  bilibili: ['i0.hdslb.com', 'i1.hdslb.com', 'i2.hdslb.com'],
  apple: [1, 2, 3, 4, 5].map(n => 'is' + n + '-ssl.mzstatic.com'),
};

export const ARTWORK_ORIGINS = Object.freeze(Object.values(hosts).flat().map(host => 'https://' + host));

// The catalogue often returns plain HTTP or a scheme-relative image. Rebuild
// a public HTTPS thumbnail on the same allowlisted CDN. No raw query survives.
export function coverFields(provider, value) {
  if (typeof value !== 'string' || !value || value.length > 1024) return {};
  if (provider === 'qq') {
    if (!/^[a-zA-Z0-9]{14}$/.test(value)) return {};
    return {coverUrl: 'https://' + hosts.qq[0] + '/music/photo_new/T002R300x300M000' + value + '.jpg'};
  }
  if (!Object.hasOwn(hosts, provider) || /[\s\\#\p{C}]/u.test(value) || !/^(?:https?:)?\/\//i.test(value)) return {};
  let url;
  try { url = new URL(value.startsWith('//') ? 'https:' + value : value); } catch { return {}; }
  if (!hosts[provider].includes(url.hostname) || url.username || url.password || url.port) return {};
  const origin = 'https://' + url.hostname;
  if (provider === 'netease') {
    if (!/^\/[\w=-]{8,64}\/\d{1,24}\.(?:jpg|jpeg|png|webp)$/i.test(url.pathname) ||
        (url.search && !/^\?param=\d{1,4}y\d{1,4}$/.test(url.search))) return {};
    return {coverUrl: origin + url.pathname + '?param=160y160'};
  }
  if (url.search) return {};
  if (provider === 'bilibili') {
    const image = /^(\/bfs\/(?:archive|new_dyn)\/[a-f\d]{32,64}\.(?:jpg|jpeg|png|webp))(?:@[\w.-]{1,48})?$/i.exec(url.pathname);
    return image ? {coverUrl: origin + image[1] + '@240w_135h_1c.webp'} : {};
  }
  if (!/^\/image\/thumb\/Music[A-Za-z\d]*\/(?:[\w.%~-]+\/){1,14}\d{1,4}x\d{1,4}bb\.(?:jpg|jpeg|png|webp)$/i.test(url.pathname) ||
      /%(?:2f|5c|3f|23|25)/i.test(url.pathname)) return {};
  return {coverUrl: origin + url.pathname};
}
