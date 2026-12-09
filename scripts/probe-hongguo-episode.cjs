const { fetchEpisodeList, fetchPlayUrlSingle } = require('../src/native/hongguo');

(async () => {
  const seriesId = '7703131459510340633';
  const catalog = await fetchEpisodeList(seriesId, { force: true });
  console.log(JSON.stringify({ stage: 'catalog', count: catalog.total, source: catalog.source }));
  for (const selected of [{ number: 1 }, { number: 92 }, { number: 93 }, { number: 4, vid: '7516512118569454654', series: '7516411117833292825' }]) {
    const episode = catalog.episodes.find(row => row.vid_index === selected.number);
    if (!episode && !selected.vid) continue;
    const media = await fetchPlayUrlSingle(selected.vid || episode.vid, selected.series || seriesId,
      { force: true, quality: 'auto', contentType: selected.vid ? undefined : episode.content_type });
    console.log(JSON.stringify({ stage: 'control-model', series: selected.series || seriesId,
      episode: selected.number, available: Boolean(media.url), route: media.sourceProvider,
      width: media.width, height: media.height, codec: media.codec,
      attempts: media.attempts, codes: media.sources?.map(item => item.code) }));
    if (media.sources?.some(item => ['RATE_LIMITED','HTTP_429','HTTP_401','HTTP_403','BUSINESS_REJECTED'].includes(item.code))) break;
  }
})().catch(error => { console.error(JSON.stringify({ stage: 'probe', code: error.code || 'FAILED', message: error.message })); process.exitCode = 1; });
