import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const app = require(process.argv[2] + '/src/native/app-source.js');
for (const [episode, vid] of [[92, '7703131511410674712'], [93, '7703131513528798232']]) {
  try {
    const result = await app.fetchAppPlayUrl(vid, { quality: 'auto', contentType: '1004', allowSdk: false });
    console.log(JSON.stringify({ stage: 'upstream-desktop', episode,
      available: Boolean(result.url), route: result.sourceProvider, width: result.width,
      height: result.height, codec: result.codec }));
  } catch (error) {
    console.log(JSON.stringify({ stage: 'upstream-desktop', episode, available: false, code: error.code, status: error.status,
      kind: !error.code && !error.status && error.name }));
    if (['BUSINESS_REJECTED', 'RATE_LIMITED', 'DEVICE_REGISTRATION_FAILED'].includes(error.code)
      || [401, 403, 429].includes(error.status)) break;
  }
}
