// Episode lists must belong to the requested series; no first-key/first-item fallback.
const assert = require('node:assert/strict');
const axios = require('axios');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');
const { fetchEpisodeList } = require('../src/native/hongguo');
const { findAlternateDirectory } = require('../src/native/series-source-fallback');
const appSource = require('../src/native/app-source');
(async () => {
  const originalGet = axios.get, originalPost = axios.post, originalAppDirectory = appSource.fetchAppEpisodeList;
  try {
    appSource.fetchAppEpisodeList = async () => { throw new Error('模拟 App 目录暂不可用'); };
    let webRequests = 0;
    axios.get = async () => { webRequests++; throw new Error('website must not be queried'); };
    axios.post = async () => ({ status: 200, headers: {}, data: Buffer.from(JSON.stringify({ code: 0, data: {} })) });
    await assert.rejects(fetchEpisodeList('123456'), /不一致/);

    axios.post = async () => ({ status: 200, headers: {}, data: Buffer.from(JSON.stringify({
      code: 0, data: { '999999': { video_data: { series_title: '另一部', series_id: '999999', video_list: [{ vid: '1', vid_index: 1, series_id: '999999' }] } } },
    })) });
    await assert.rejects(fetchEpisodeList('123459'), /不一致/);

    axios.post = async () => ({ status: 200, headers: {}, data: Buffer.from(JSON.stringify({
      code: 0, data: { '123457': { video_data: { series_title: '本剧', series_id: '123457', video_list: [{ vid: '21', vid_index: 1, series_id: '123457' }] } } },
    })) });
    const api = await fetchEpisodeList('123457');
    assert.deepEqual(api.episodes.map(item => item.vid), ['21']);
    assert.equal(api.series_id, '123457');

    const legacyPost = axios.post;
    const longId = '7709026424497130521';
    axios.post = async () => ({ status: 200, headers: {}, data: Buffer.from(
      `{"code":0,"data":{"${longId}":{"video_data":{"series_id":${longId},"video_list":[{"vid":7690112243203050521}]}}}}`) });
    assert.equal((await fetchEpisodeList(longId)).episodes[0].vid, '7690112243203050521');

    let attempts = 0;
    axios.post = async () => ({ status: 200, headers: {}, data: Buffer.alloc(0) });
    appSource.fetchAppEpisodeList = async (sid, opts) => {
      attempts++;
      if (attempts !== 2) throw Object.assign(new Error('拒绝'), { code: 'BUSINESS_REJECTED' });
      assert.ok(opts.deadline <= Date.now() + 6000);
      return { series_id: sid, episode_cnt: 70, video_list: Array.from({ length: 70 },
        (_, i) => ({ vid: String(i + 100), vid_index: i + 1 })) };
    };
    const [recovered, duplicate] = await Promise.all([fetchEpisodeList('88881'), fetchEpisodeList('88881')]);
    assert.equal(recovered.source, 'app');
    assert.equal(recovered.episodes[69].vid, '169');
    assert.equal(recovered, duplicate);
    assert.equal(attempts, 2);
    axios.post = async () => ({ status: 200, headers: { 'retry-after': '60' }, data: '' });
    await assert.rejects(fetchEpisodeList('88882'), { code: 'RATE_LIMITED' });
    assert.equal(attempts, 3);
    axios.post = legacyPost;

    const appId = '123460';
    const episodes = [{ vid: '7690112243203050521', vid_index: 2, content_type: 1001 },
      { vid: '7690112243203050522', vid_index: 1 }];
    appSource.fetchAppEpisodeList = async sid => {
      assert.equal(sid, appId);
      return { series_id: sid, episode_cnt: 2, video_list: episodes };
    };
    const app = await fetchEpisodeList(appId);
    assert.equal(app.source, 'app');
    assert.deepEqual(app.episodes.map(ep => [ep.vid, ep.content_type]), [[episodes[1].vid, '1004'], [episodes[0].vid, '1001']]);

    appSource.fetchAppEpisodeList = async sid => ({ series_id: sid, episode_total_cnt: 2, video_list: [episodes[1]] });
    const stale = await fetchEpisodeList(appId, { force: true });
    assert.equal(stale.stale, true);
    assert.deepEqual(stale.episodes, app.episodes);

    const newId = '123461';
    appSource.fetchAppEpisodeList = async sid => ({ series_id: sid, video_list: [episodes[0], episodes[0]] });
    await assert.rejects(fetchEpisodeList(newId), /分集目录读取失败/);
    assert.equal(webRequests, 0, 'directory failures only try App routes');

    const main = readFileSync(resolve(__dirname, '../main.js'), 'utf8');
    const saved = { series_id: newId, updatedAt: 123, total: 2, dismissed: true, episodes: [
      { vid: '11', vid_index: 1 }, { vid: '12', vid_index: 2, locked: true },
    ] };
    let finishRefresh;
    let refreshCount = 0;
    let saveCount = 0;
    const written = [];
    const context = vm.createContext({ hongguo: { fetchEpisodeList: () => {
      refreshCount++;
      return new Promise(resolve => { finishRefresh = resolve; });
    } }, console: { warn() {} }, seriesRegistry: [saved], saveSeriesRegistry: () => { saveCount++; },
    upsertSeriesRegistry: data => written.push(data) });
    vm.runInContext(main.slice(main.indexOf('const refreshingSeriesDirectories'), main.indexOf('// ===== 下载队列调度')), context);
    const fallback = await context.loadSeriesDirectory(newId);
    assert.equal(fallback.stale, true);
    assert.deepEqual(fallback.episodes, saved.episodes);
    assert.equal(saveCount, 1);
    assert.equal(saved.dismissed, false);
    await context.loadSeriesDirectory(newId);
    assert.equal(refreshCount, 1);
    finishRefresh({ episodes: [saved.episodes[0]] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(written, [], 'a shorter directory must not replace the last full copy');
    await context.loadSeriesDirectory(newId);
    saved.dismissed = true;
    finishRefresh({ episodes: saved.episodes });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(written, [], 'background refresh must not restore a series removed while loading');
    context.hongguo.fetchEpisodeList = fetchEpisodeList;
    saved.episodes[1].vid_index = 3;
    await assert.rejects(context.loadSeriesDirectory(newId), /分集目录读取失败/);

    const alternate = { series_id: 'hema:123', series_title: '本剧 第3季', episode_count: 2 };
    const altData = { ...alternate, total: 2, episodes: [
      { vid: 'hema:123:30', vid_index: 1, locked: false }, { vid: 'hema:123:31', vid_index: 2, locked: true },
    ] };
    let rows = [alternate];
    let available = false;
    const persisted = [];
    const handler = vm.createContext({
      ipcMain: { handle: (_name, fn) => { handler.pick = fn; } },
      console: { error() {} }, require: () => ({ findAlternateDirectory }),
      searchSeriesForSource: async (_keyword, { source }) => ({ success: true, results: source === 'hema' ? rows : [] }),
      loadSeriesDirectory: async () => {
        if (available) return { series_id: newId, episodes: [] };
        throw new Error('App 目录不可用');
      },
      enabledMediaSources: () => [{ id: 'hongguo' }, { id: 'xifan' }, { id: 'hema' }],
      hongguo: { fetchEpisodeList: async sid => { assert.equal(sid, alternate.series_id); return altData; } },
      upsertSeriesRegistry: data => persisted.push(data),
    });
    vm.runInContext(main.slice(main.indexOf("ipcMain.handle('search-resolve'"), main.indexOf('// Confirmed season relationships')), handler);
    const selection = { series_title: '本剧第三季', episode_count: 2 };
    const switched = await handler.pick({}, newId, selection);
    assert.equal(switched.success, true);
    assert.equal(switched.data.series_id, alternate.series_id);
    assert.equal(switched.data.switchedFrom, newId);
    assert.equal(switched.data.episodes[1].locked, true);
    assert.equal(persisted.length, 1);
    for (const invalid of [
      [{ ...alternate, series_title: '本剧第四季' }],
      [{ ...alternate, episode_count: 3 }],
      [alternate, { ...alternate, series_id: 'hema:124' }],
    ]) {
      rows = invalid;
      assert.equal((await handler.pick({}, newId, selection)).success, false);
    }
    rows = [alternate];
    altData.episodes[0].locked = true;
    assert.equal((await handler.pick({}, newId, selection)).success, false);
    assert.equal((await handler.pick({}, newId)).success, false, 'exact-ID callers do not silently change sources');
    available = true;
    assert.equal((await handler.pick({}, newId, selection)).data.series_id, newId);
    assert.equal(persisted.length, 1);
  } finally {
    axios.get = originalGet; axios.post = originalPost;
    appSource.fetchAppEpisodeList = originalAppDirectory;
  }
  console.log('PASS hongguo identity: App episode lists must match the requested series');
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
