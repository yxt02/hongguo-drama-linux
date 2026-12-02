const upstream = process.argv[2];
const vid = '7709026439609535550';
const opts = { quality: '1080p', contentType: '1004', allowSdk: false };
const report = (route, p) => console.log(JSON.stringify({ route, ok: !!p?.url, codec: p?.codec, width: p?.width || p?.videoWidth, height: p?.height || p?.videoHeight }));
const failed = (route, e) => console.log(JSON.stringify({ route, code: e?.code || 'UNAVAILABLE', status: e?.status }));
(async () => {
  const sdk = require(upstream+'/src/native/openhongguo-source');
  try { report('openhongguo-0.4.1',await sdk.fetchPlayUrlSingle(vid,opts)); }
  catch(e){ failed('openhongguo-0.4.1',e); }
  const policy = require(upstream + '/src/native/source-policy');
  const app = require(upstream + '/src/native/app-source');
  const routes = ['preload_current','video_tab','player_b','player_a','model_0','model_1','legacy'];
  for (const selected of ['video_tab','player_a','model_0','model_1']) {
    policy.setPolicy({ revision: routes.indexOf(selected) + 1, routes: routes.map((id,i) => ({
      id, order: i, enabled: id === selected, auth: id === 'legacy' ? 'player' : 'v5',
    })) });
    try { report(selected, await app.fetchAppPlayUrl(vid, opts)); }
    catch(e){ failed(selected,e); if ([401,403,429].includes(e.status)||['RATE_LIMITED','BUSINESS_REJECTED'].includes(e.code)) break; }
  }
})().catch(e=>{failed('probe',e); process.exitCode=1});
