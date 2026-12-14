const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough, Readable } = require('node:stream');
const { text } = require('node:stream/consumers');
const { firstUsable } = require('../src/native/app-routes');
const { openAppVideo } = require('../src/native/app-video-transfer');
const { fetchEpisodeList, fetchPlayUrlSingle, markAppMediaSuccess, markAppMediaFailure } = require('../src/native/hongguo');
const app = require('../src/native/app-source');
const axios = require('axios');
const wait = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
const options = { delay: 10, mayContinue: () => true };

test('fast primary, sequential fallbacks, terminal failure and cancellation', async () => {
  let starts = 0;
  const bad = async () => { starts++; throw new Error('empty'); };
  assert.equal(await firstUsable([async () => 1, bad], options), 1);
  assert.equal(starts, 0);
  assert.equal(await firstUsable([bad, bad, async () => 3], options), 3);
  assert.equal(starts, 2);
  await assert.rejects(firstUsable([bad, bad], { mayContinue: () => false }), /empty/);
  assert.equal(starts, 3);
  const controller = new AbortController();
  const pending = firstUsable([wait, bad], { ...options, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, {code: 'ERR_CANCELED'});
  assert.equal(starts, 3);
});

test('an incomplete backup cannot displace a valid directory', async t => {
  let complete;
  t.mock.method(app, 'fetchAppEpisodeList', async sid => new Promise(resolve => {
    complete = () => resolve({ series_id: sid, episode_cnt: 1, video_list: [{ vid: '31' }] });
  }));
  t.mock.method(axios, 'post', async () => {
    setImmediate(complete);
    return { status: 200, headers: {}, data: Buffer.from('{"code":0,"data":{"27":{"video_data":{"episode_cnt":2,"video_list":[{"vid":"32"}]}}}}') };
  });
  const result = await fetchEpisodeList('27');
  assert.equal(result.episodes[0].vid, '31');
});

test('slow primary is cancelled, and a fresh reconnect never returns stale URLs', async t => {
  let primary, other;
  t.mock.method(app, 'fetchCurrentAppPlayUrl', async (_, opts) => { primary = opts.signal; return wait(primary); });
  t.mock.method(app, 'fetchUpstreamVideoTabPlayUrl', async (vid, opts) => {
    other = opts.signal;
    assert.equal(opts.quality, '1080p');
    return { vid, url: 'https://example.invalid/media', source: 'app' };
  });
  const result = await fetchPlayUrlSingle('71','29',{quality:'1080p'});
  assert.equal(result.vid, '71');
  assert.ok(primary.aborted && !other.aborted);
  for (const name of Object.keys(app).filter(n => /^fetch.*PlayUrl$/.test(n))) {
    t.mock.method(app, name, async () => { throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' }); });
  }
  assert.equal((await fetchPlayUrlSingle('71','29',{quality:'1080p',force:true,freshOnly:true})).url, null);
});

test('only a matching verified video renews the short download window', async t => {
  let clock = Date.now(), calls = 0;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(app, 'fetchCurrentAppPlayUrl', async vid => ({
    vid, source: 'app', url: 'https://example.invalid/' + ++calls,
  }));
  const lookup = () => fetchPlayUrlSingle('72', '29', { quality: '1080p' });
  const first = await lookup();
  clock += 35000;
  markAppMediaSuccess(first);
  assert.equal((await lookup()).url, first.url);
  clock += 31000;
  markAppMediaSuccess({ ...first, vid: '73' });
  assert.notEqual((await lookup()).url, first.url);
  markAppMediaFailure(first);
  const current = await lookup();
  assert.equal(calls, 2, 'an older failed transfer cannot invalidate its replacement');
  markAppMediaFailure(current);
  assert.notEqual((await lookup()).url, current.url);
});

const media = { source: 'app', rendition: 0, vid: '11', url: 'primary', width: 1920, height: 1080, codec: 'hevc' };
const pair = { ...media, variants: [{...media, url:'wrong', rendition:1}, {...media, url:'backup'}] };
test('CDN delivering bytes wins over silent HTTP 200. Preserve the full first packet', async () => {
  const stalled = new PassThrough();
  const calls = [];
  const response = await openAppVideo(pair, {}, async item => {
    calls.push(item.url);
    return { data: item.url === 'primary' ? stalled : Readable.from([Buffer.from('whole'), Buffer.from(' packet')]) };
  }, 10);
  assert.deepEqual(calls, ['primary','backup']);
  assert.ok(stalled.destroyed);
  assert.equal(await text(response.data), 'whole packet');
});

test('never interrupt an advancing transfer, reject empty bodies and stop on cancellation', async () => {
  const body = new PassThrough();
  let calls = 0;
  body.write('first');
  const result = await openAppVideo(pair, {}, async () => { calls++; return {data:body}; }, 10);
  await new Promise(resolve => setTimeout(resolve, 25));
  body.end('last');
  assert.equal(await text(result.data), 'firstlast');
  assert.equal(calls, 1);
  await assert.rejects(openAppVideo(pair, {}, async () => ({data:Readable.from([])})), /响应为空/);
  const controller = new AbortController();
  const silent = new PassThrough();
  const pending = openAppVideo(pair, {signal:controller.signal}, async () => ({ data:silent }));
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, {code:'ERR_CANCELED'});
  assert.ok(silent.destroyed);
});
