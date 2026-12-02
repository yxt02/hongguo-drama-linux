import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fs = require('node:fs');
const file = process.argv[2] + '/src/native/app-source.js';
const marker = 'successfulRoute = routeCandidate.id;';
const original = fs.readFileSync(file, 'utf8');
if (!original.includes(marker)) throw new Error('Missing upstream route marker');
fs.writeFileSync(file, original.replace(marker, marker + '\nconsole.log(JSON.stringify({stage: "upstream-route", route: successfulRoute}));'));
const app = require(file);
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
