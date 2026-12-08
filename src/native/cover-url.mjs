const publicCoverHosts = ['p3-novel.byteimg.com', 'p6-novel.byteimg.com'];

export function coverCandidates(value) {
  try {
    const raw = String(value || '').trim().replace(/&amp;/gi, '&');
    const url = new URL(raw.startsWith('//') ? 'https:' + raw : raw);
    if (!['http:', 'https:'].includes(url.protocol)) return [];
    const heic = /\.(?:heic|heif)$/i.test(url.pathname);
    const original = !url.username && !url.password && !heic ? [url.href] : [];
    const object = /(^|\.)(fqnovelpic\.com|byteimg\.com)$/i.test(url.hostname)
      && !url.port && url.pathname.match(/^\/novel-pic\/([a-z0-9_-]+)~/i);
    if (!object) return original;
    const variants = publicCoverHosts.map(host => `https://${host}/novel-pic/${object[1]}~tplv-shrink:640:0.image`);
    return [...new Set([...original, ...variants])];
  } catch (_) { return []; }
}
