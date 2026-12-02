const { fetchEpisodeList, fetchPlayUrlSingle } = require('../src/native/hongguo');

(async () => {
  const seriesId = '7703131459510340633';
  const catalog = await fetchEpisodeList(seriesId, { force: true });
  console.log(JSON.stringify({ stage: 'catalog', count: catalog.total, source: catalog.source }));
  let failed = 0;
  for (const number of [89, 90, 91, 92, 93, 94, 95, 99, 100]) {
    const episode = catalog.episodes.find(row => row.vid_index === number);
    if (!episode) { failed++; console.log(JSON.stringify({ stage: 'model', episode: number, missing: true })); continue; }
    const media = await fetchPlayUrlSingle(episode.vid, seriesId, { force: true, quality: 'auto', contentType: episode.content_type });
    if (!media.url) failed++;
    console.log(JSON.stringify({ stage: 'model', episode: number, locked: episode.locked, passed: Boolean(media.url), route: media.sourceProvider,
      width: media.width, height: media.height, codec: media.codec, attempts: media.attempts, codes: media.sources?.map(item => item.code) }));
    if (media.sources?.some(item => ['RATE_LIMITED','HTTP_429','HTTP_401','HTTP_403','BUSINESS_REJECTED'].includes(item.code))) break;
  }
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(JSON.stringify({ stage: 'probe', code: error.code || 'FAILED', message: error.message })); process.exitCode = 1; });
