const title = '社恐的我，被迫闪婚国民女神第四季';
const sid = '7709026424497130521', vid = '7709026439609535550';
const report = row => console.log(JSON.stringify(row));
(async () => {
  if (process.argv[2]) {
    const app = require(process.argv[2] + '/src/native/app-source.js');
    try {
      const p = await app.fetchAppPlayUrl(vid, { quality: '1080p', contentType: '1004', allowSdk: false });
      report({ provider: 'upstream-8.5-app', ok: !!p.url, codec: p.codec, width: p.width || p.videoWidth, height: p.height || p.videoHeight });
    } catch (error) { report({ provider: 'upstream-8.5-app', code: error.code, status: error.status }); }
    return;
  }
  const main = require('../src/native/hongguo');
  const checks = [
    main.fetchEpisodeList(sid, { force: true }).then(r => report({ provider: 'directory', count: r.total, target: r.episodes.find(e => e.vid_index === 18) })),
    ...['xifan', 'hema'].map(provider => Promise.resolve().then(async () => {
      const r = await require('../src/native/' + provider).search(title, 1);
      const rows = Array.isArray(r) ? r : r.list || r.series || r.results || [];
      report({ provider, shape: Object.keys(r), results: rows.slice(0, 5).map(e => ({ title: e.title || e.series_title, total: e.total || e.episode_cnt, id: e.series_id })) });
    }).catch(error => report({ provider, code: error.code || 'FAILED', status: error.status || error.response?.status }))),
  ];
  await Promise.all(checks);
  const r = await main.fetchPlayUrlSingle(vid, sid, { force: true, quality: 'auto' });
  report({ provider: 'linux-1.75.2', ok: !!r.url, width: r.width, height: r.height, codec: r.codec, route: r.sourceProvider, attempts: r.attempts });
})().catch(error => { report({ error: error.code || 'FAILED' }); process.exitCode = 1; });
