// Offline App playback-source checks: empty 200 responses and automatic quality locking.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = path.resolve(__dirname, '../src/native/app-source.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const vid = '7700946421087751193';

function load(axios, { realDevice = false, getPlaybackDevice, registrationDelay, now } = {}) {
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    exports: module.exports,
    require(name) {
      if (name === 'node:crypto') return crypto;
      if (name === './sm3') return require('../src/native/sm3');
      if (name === './playback-v5') return require('../src/native/playback-v5');
      if (name === './download-quality') return require('../src/native/download-quality');
      if (name === './playback-device') return getPlaybackDevice ? { getPlaybackDevice, registrationDelay } : realDevice ? require('../src/native/playback-device')
        : { getPlaybackDevice: async () => ({ device_id: '1000000000000001', iid: '1000000000000002', cdid: 'fixture' }) };
      if (name === 'axios') return axios;
      return require(name);
    },
    Date: class extends Date { static now() { return now ? now() : Date.now(); } },
    Buffer,
    URL,
    AbortSignal,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(source, context, { filename: sourcePath });
  return module.exports;
}

function modelResponse(rows) {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    data: JSON.stringify({
      code: 0,
      data: {
        [vid]: {
          video_model: {
            fallback_api: 'https://api5-normal-sinfonlineb.fqnovel.com/fallback',
          },
        },
      },
    }),
  };
}

function fallbackResponse(rows) {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    data: JSON.stringify({ code: 0, video_info: { data: { video_list: rows } } }),
  };
}

function row(definition, width, height, suffix) {
  return {
    codec_type: 'h264',
    quality_desc: definition,
    video_meta: { codec_type: 'h264', definition, vwidth: width, vheight: height },
    main_url: `https://qznovelvod.com/${suffix}.mp4`,
    backup_url: `https://fqnovelvod.com/${suffix}-backup.mp4`,
  };
}

function checkPlaybackV5Envelope() {
  const now = 1800000000000;
  const sm3 = require('../src/native/sm3');
  const signer = new URL('https://example.test/model?device_id=123&iid=456&cdid=synthetic&version_name=7.4.5.32&channel=update_64&os_version=16&device_type=TestTV&_rticket=1800000000003');
  const queryHash = sm3(Buffer.from(signer.search.slice(1)));
  const bodyHash = crypto.createHash('md5').update(Buffer.from('H4sIAAECAwQ=', 'base64')).digest();
  const module = { exports: {} };
  const file = path.join(path.dirname(sourcePath), 'playback-v5.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8') + '\nmodule.exports = { medusa, hashF13 };', {
    module, Buffer, Date: { now: () => now }, Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
    require: name => name === 'node:crypto' ? { ...crypto, randomBytes: size => size === 18
      ? Buffer.from('synthetic'.padEnd(24, 'A'), 'base64url') : Buffer.from([0, 0, 0, 128]) }
      : name === './sm3' ? sm3 : require(name),
  }, { filename: file });
  const { medusa, hashF13 } = module.exports;
  const ts = now / 1000;
  const value = medusa(queryHash, hashF13(queryHash, bodyHash, ts), ts, Object.fromEntries(signer.searchParams), 312, now);
  // SHA-256 of the independent synthetic x-medusa wire fixture in hongguoTV PR #122.
  assert.equal(crypto.createHash('sha256').update(value).digest('hex'),
    '34e28e564fc7b3e9dae89e335b0c2abd159f642fd8db3ec50ad219ce4795b21f');
  const preloadValue = medusa(queryHash, hashF13(queryHash, bodyHash, ts), ts,
    Object.fromEntries(signer.searchParams), 312, now, true);
  // Same synthetic inputs passed through the v5 signer in jackotom/hongguo-drama 8.5.
  assert.equal(crypto.createHash('sha256').update(preloadValue).digest('hex'),
    '36b7ca75b98eb02b90cdd8a04afa37fd747a7428b6fdf22ce8033c91e1138571');
}

(async () => {
  checkPlaybackV5Envelope();
  const empty = await load(async () => ({
    status: 200,
    headers: { 'content-type': 'application/json', 'x-tt-logid': 'empty-log' },
    data: '',
  })).fetchAppPlayUrl(vid, { quality: 'auto' }).then(
    () => { throw new Error('empty 200 response must fail'); },
    error => error,
  );
  assert.equal(empty.code, 'EMPTY_RESPONSE');
  assert.match(empty.message, /空响应/);

  let call = 0;
  const api = load(async () => {
    call += 1;
    return call === 1
      ? modelResponse()
      : fallbackResponse([row('1080p', 1080, 1920, 'best'), row('720p', 720, 1280, 'lower')]);
  });
  const selected = await api.fetchAppPlayUrl(vid, { quality: 'auto' });
  assert.equal(selected.quality, '1080p');
  assert.equal(selected.variants.length, 2, 'main and backup URLs for the best rendition only');
  assert.ok(selected.variants.every(item => item.url.includes('best')), 'auto must not silently fall through to 720p');

  const inlineResponse = (rows, id = vid) => ({ status: 200, headers: {}, data: JSON.stringify({ code: 0,
    data: { [id]: { video_model: { video_list: rows, fallback_api: 'https://vod.snssdk.com/must-not-fetch' } } } }) });
  const plain = { ...row('1080p', 1080, 1920, 'inline'), encrypt_info: { encrypt: false } };
  const current = load(async config => {
    assert.equal(new URL(config.url).pathname, '/novel/player/multi_video_model/preload/v1');
    assert.equal(config.headers['Content-Encoding'], 'gzip');
    assert.equal(config.headers.Cookie, undefined);
    assert.deepEqual(JSON.parse(require('node:zlib').gunzipSync(config.data)).mixed_video_id_map, { '1004': [vid] });
    return { status: 200, headers: {}, data: JSON.stringify({ data: { '1004': { [vid]: { video_model: { video_list: [plain] } } } } }) };
  });
  const currentResult = await current.fetchCurrentAppPlayUrl(vid);
  assert.equal(currentResult.sourceProvider, 'app-current');
  assert.equal(currentResult.url, plain.main_url);
  assert.equal(currentResult.width, 1080);
  await assert.rejects(load(async () => inlineResponse([plain], '999')).fetchCurrentAppPlayUrl(vid),
    error => error.code === 'MISSING_MODEL');
  const player = load(async config => {
    const url = new URL(config.url);
    assert.equal(url.pathname, '/novel/player/multi_video_model/player/v1');
    assert.equal(url.searchParams.get('version_code'), '74532');
    assert.equal(config.method, 'POST');
    assert.deepEqual(JSON.parse(require('node:zlib').gunzipSync(config.data)).mixed_video_id_map, { '1004': [vid] });
    return inlineResponse([plain]);
  });
  const playerResult = await player.fetchAppPlayerPlayUrl(vid, { quality: '1080p' });
  assert.equal(playerResult.sourceProvider, 'app-player');
  assert.equal(playerResult.url, plain.main_url);
  await assert.rejects(load(async () => inlineResponse([plain], '999')).fetchAppPlayerPlayUrl(vid),
    error => error.code === 'MISSING_MODEL');
  await assert.rejects(load(async () => ({ status: 200, headers: { 'retry-after': '30' }, data: '' }))
    .fetchCurrentAppPlayUrl(vid), error => error.code === 'RATE_LIMITED');
  const sid = '7706908220253555737';
  const directory = load(async config => {
    assert.equal(new URL(config.url).pathname, '/novel/player/video_detail/v1/');
    assert.deepEqual(JSON.parse(require('node:zlib').gunzipSync(config.data)), {
      series_id: sid, biz_param: { caller_scene: 'single_col', detail_page_version: 0, from_video_id: '',
        need_all_video_definition: false, need_mp4_align: false, source: 4, video_id_type: 1 },
    });
    return { status: 200, headers: {}, data: `{"code":0,"data":{"video_data":{"series_id":${sid},"related_album_id":7692285951275437001,"related_novel_book_id":7207407370291383001,"video_list":[{"vid":${vid},"vid_index":1}]}}}` };
  });
  const detail = await directory.fetchAppEpisodeList(sid);
  assert.equal(detail.series_id, sid);
  assert.equal(detail.related_album_id, '7692285951275437001');
  assert.equal(detail.related_novel_book_id, '7207407370291383001');
  assert.equal(detail.video_list[0].vid, vid);
  await assert.rejects(load(async () => ({ status: 200, headers: {}, data: '{"code":0,"data":{"video_data":{"series_id":"99"}}}' }))
    .fetchAppEpisodeList(sid), /不一致/);
  const contentType = load(async config => {
    assert.deepEqual(JSON.parse(require('node:zlib').gunzipSync(config.data)).mixed_video_id_map, { '1001': [vid] });
    return { status: 200, headers: {}, data: { data: { '1001': { [vid]: { video_model: { video_list: [plain] } } } } } };
  });
  assert.equal((await contentType.fetchCurrentAppPlayUrl(vid, { contentType: '1001' })).url, plain.main_url);
  const tabHosts = [];
  const tab = load(async config => {
    const url = new URL(config.url);
    tabHosts.push(url.hostname);
    assert.equal(url.pathname, '/reading/bookapi/video_tab/multi_video_model/v1/');
    assert.equal(url.searchParams.get('version_code'), '74532');
    assert.equal(url.searchParams.get('video_id'), vid);
    assert.equal(url.searchParams.get('device_id'), '1000000000000001');
    assert.equal(config.method, 'GET');
    assert.equal(config.data, undefined);
    assert.equal(config.headers['x-ss-stub'], undefined);
    assert.equal(config.headers['Content-Encoding'], undefined);
    assert.ok(config.headers['x-medusa']);
    if (tabHosts.length === 1) throw Object.assign(new Error('fixture timed out'), { code: 'ETIMEDOUT' });
    return { status: 200, headers: {}, data: { code: 0, data: { video_model_data: JSON.parse(inlineResponse([plain]).data).data } } };
  });
  const tabSource = await tab.fetchVideoTabPlayUrl(vid, { quality: '1080p' });
  assert.equal(tabSource.sourceProvider, 'app-video-tab');
  assert.equal(tabSource.url, plain.main_url);
  assert.deepEqual(tabHosts, ['api5-normal-sinfonlineb.fqnovel.com', 'api5-normal-hl.fqnovel.com']);
  const upstreamTab = load(async config => {
    const url = new URL(config.url);
    assert.equal(url.hostname, 'api5-normal-sinfonlineb.fqnovel.com');
    assert.equal(url.pathname, '/reading/bookapi/video_tab/multi_video_model/v1/');
    assert.equal(url.searchParams.get('video_id'), vid);
    assert.equal(url.searchParams.get('version_code'), '74332');
    assert.equal(url.searchParams.get('channel'), 'vivo_8662_64');
    assert.equal(config.method, 'GET');
    assert.equal(config.headers['User-Agent'], 'okhttp/4.12.0');
    assert.equal(config.headers['x-ss-stub'], undefined);
    return inlineResponse([plain]);
  });
  const upstreamSource = await upstreamTab.fetchUpstreamVideoTabPlayUrl(vid, { quality: '1080p' });
  assert.equal(upstreamSource.sourceProvider, 'app-video-tab-upstream');
  assert.equal(upstreamSource.url, plain.main_url);
  let tabCalls = 0;
  const throttledTab = load(async () => { tabCalls++; return { status: 200, headers: { 'retry-after': '30' }, data: '' }; });
  await assert.rejects(throttledTab.fetchVideoTabPlayUrl(vid), error => error.code === 'RATE_LIMITED');
  assert.equal(tabCalls, 1, 'the alternate host must honor an explicit backoff');
  await assert.rejects(load(async () => inlineResponse([plain], '999')).fetchVideoTabPlayUrl(vid),
    error => error.code === 'MISSING_MODEL');
  const identities = [{ device_id: '11', iid: '12', cdid: 'fixture' }, { device_id: '21', iid: '22', cdid: 'fixture' }];
  let recoverCalls = 0, renewals = 0;
  const recovery = load(async config => {
    recoverCalls++;
    if (new URL(config.url).searchParams.get('device_id') === '11') return { status: 200, headers: {}, data: '' };
    return inlineResponse([plain]);
  }, { getPlaybackDevice: async (_request, rejected) => {
    if (rejected) { assert.equal(rejected, identities[0]); renewals++; }
    return identities[rejected ? 1 : 0];
  } });
  assert.equal((await recovery.fetchAppPlayUrl(vid)).url, plain.main_url, 'empty model response renews the device and recovers');
  assert.equal(recoverCalls, 2);
  assert.equal(renewals, 1);
  for (const status of [200, 403, 404]) {
    let calls = 0, refreshed = 0;
    const unavailable = load(async () => { calls++; return { status, headers: {}, data: '' }; },
      { getPlaybackDevice: async (_request, rejected) => { if (rejected) refreshed++; return identities[rejected ? 1 : 0]; } });
    await assert.rejects(unavailable.fetchAppPlayUrl(vid), error => status === 200 ? error.code === 'EMPTY_RESPONSE' : error.status === status);
    assert.equal(calls, status === 200 ? 2 : 1, 'one recovery only; HTTP rejection must not rotate devices');
    assert.equal(refreshed, status === 200 ? 1 : 0);
  }
  let cooldownCalls = 0;
  await assert.rejects(load(async () => { cooldownCalls++; return { status: 200, headers: {}, data: '' }; },
    { getPlaybackDevice: async () => identities[0] }).fetchAppPlayUrl(vid), error => error.code === 'EMPTY_RESPONSE');
  assert.equal(cooldownCalls, 2, 'cooldown permits one alternate route without registering another device');
  let clock = Date.now(), slowCalls = 0;
  const slowRegistration = load(async config => {
    slowCalls++;
    assert.ok(config.timeout > 11000, 'slow initial registration must not consume the model budget');
    return inlineResponse([plain]);
  }, { now: () => clock, getPlaybackDevice: async () => { clock += 11900; return identities[0]; } });
  assert.equal((await slowRegistration.fetchAppPlayUrl(vid)).url, plain.main_url);
  assert.equal(slowCalls, 1);
  let sessionCalls = 0;
  const recovering = load(async () => inlineResponse([plain]), {
    registrationDelay: () => 5,
    getPlaybackDevice: async () => {
      if (++sessionCalls === 1) throw Object.assign(new Error('cooldown'), { registrationFailure: 'TIMEOUT' });
      return identities[0];
    },
  });
  assert.equal((await recovering.fetchAppPlayUrl(vid, { deadline: Date.now() + 20000 })).url, plain.main_url);
  assert.equal(sessionCalls, 2, 'retry after a cached transport failure expires');
  const hosts = [];
  const alternate = load(async config => {
    hosts.push(new URL(config.url).hostname);
    if (hosts.length === 1) return { status: 200, headers: {}, data: '' };
    assert.equal(config.headers.Connection, 'close');
    return inlineResponse([plain]);
  }, { getPlaybackDevice: async () => identities[0] });
  assert.equal((await alternate.fetchAppPlayUrl(vid)).url, plain.main_url);
  assert.deepEqual(hosts, ['api5-normal-sinfonlineb.fqnovel.com', 'api5-normal-hl.fqnovel.com']);
  let inlineCalls = 0;
  const direct = load(async config => {
    inlineCalls++;
    assert.equal(new URL(config.url).searchParams.get('device_id'), '1000000000000001');
    assert.ok(config.headers['x-medusa']);
    assert.ok(config.headers['x-gorgon']);
    assert.equal(config.headers.Cookie, undefined);
    return inlineResponse([plain]);
  });
  assert.equal((await direct.fetchAppPlayUrl(vid)).url, plain.main_url);
  assert.equal(inlineCalls, 1, 'inline model must not fetch the obsolete fallback endpoint');
  assert.equal((await direct.fetchAppPlayUrl(vid, { quality: '1080p' })).width, 1080);

  // Encode a synthetic Spade key, so the real decoder is exercised without captured credentials.
  const keyHex = '0123456789abcdef0123456789abcdef';
  const raw = Buffer.alloc(34), previous = [246, 85], keyPlain = Buffer.from(`0${keyHex}`);
  for (let i = 0; i < keyPlain.length; i++) {
    raw[i + 1] = ((keyPlain[i] + 21 + i.toString(2).split('1').length - 1) & 255) ^ previous[i & 1];
    previous[i & 1] = raw[i + 1];
  }
  raw[0] = 48 ^ raw[1] ^ raw[2];
  const encrypted = { ...plain, encrypt_info: { encrypt: true, spade_a: raw.toString('base64') } };
  const keyed = await load(async () => inlineResponse([encrypted])).fetchAppPlayUrl(vid);
  assert.equal(keyed.contentKey, keyHex);
  for (const info of [{ encrypt: true }, {}, { encrypt: true, spade_a: 'bad' }]) {
    await assert.rejects(load(async () => inlineResponse([{ ...plain, encrypt_info: info }])).fetchAppPlayUrl(vid),
      error => error.code === 'INVALID_RESPONSE');
  }
  await assert.rejects(load(async () => inlineResponse([plain], '999')).fetchAppPlayUrl(vid),
    error => error.code === 'MISSING_MODEL');
  await assert.rejects(load(async () => inlineResponse([{ ...plain, main_url: 'https://127.0.0.1/private', backup_url: '' }])).fetchAppPlayUrl(vid),
    error => error.code === 'SECURITY_BLOCKED');
  let registrations = 0, modelCalls = 0;
  const registered = load(async config => {
    if (new URL(config.url).pathname === '/service/2/device_register/') {
      registrations++;
      assert.equal(config.method, 'POST');
      assert.ok(Buffer.isBuffer(config.data));
      assert.ok(config.timeout > 0 && config.timeout <= 12000);
      return { status: 200, headers: {}, data: '{"device_id_str":"9007199254740993","install_id_str":"9007199254741993","device_token":"synthetic-unused-token"}' };
    }
    modelCalls++;
    const query = new URL(config.url).searchParams;
    assert.equal(query.get('device_id'), '9007199254740993');
    assert.equal(query.get('iid'), '9007199254741993');
    assert.equal(config.headers.Cookie, undefined);
    return inlineResponse([plain]);
  }, { realDevice: true });
  const simultaneous = await Promise.all([registered.fetchAppPlayUrl(vid), registered.fetchAppPlayUrl(vid)]);
  assert.equal(registrations, 1, 'real device module and transport must share registration');
  assert.equal(modelCalls, 2);
  assert.ok(simultaneous.every(result => result.url === plain.main_url));
  assert.doesNotMatch(JSON.stringify(simultaneous), /synthetic-unused-token/);
  console.log('PASS app source recovery: empty response, legacy quality lock, inline URLs/keys and trust boundaries');
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
