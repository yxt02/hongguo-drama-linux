const vid = '7709026439609535550';
const title = '社恐的我，被迫闪婚国民女神第四季';
const normalized = s => s.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu,'');
async function alternateCatalog(provider) {
  const api = require('../src/native/'+provider);
  for (const phrase of [title, '闪婚国民女神第四季', '闪婚国民女神']) {
    const found = await api.search(phrase, 1);
    const exact = (found.results || []).filter(s=>normalized(s.series_title)===normalized(title));
    console.log(JSON.stringify({provider, ok:found.success, examined:found.results?.length||0, exact:exact.length}));
    for (const item of exact.slice(0,1)) {
      const list = await api.fetchEpisodeList(item.series_id);
      const ep = list.episodes.find(e=>e.vid_index===18);
      console.log(JSON.stringify({provider, episode:18, total:list.total, locked:ep?.locked, exactMatch:list.series_title===title}));
    }
    if (exact.length) return;
  }
}
(async()=>{
  const tasks = [
    ...['xifan','hema'].map(alternateCatalog),
    (async()=>{
      const r=await require('../src/native/probe-plain-preload').fetchCompatPreloadPlayUrl(vid,{quality:'1080p'});
      console.log(JSON.stringify({provider:'hongguo-web-preload',ok:!!r.url,width:r.width,height:r.height,codec:r.codec}));
    })().catch(e=>console.log(JSON.stringify({provider:'hongguo-web-preload',code:e.code||'FAILED',status:e.status}))),
  ];
  await Promise.allSettled(tasks);
})().catch(()=>{process.exitCode=1;});
