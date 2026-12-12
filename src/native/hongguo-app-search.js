// Registered, signed App search; the caller chooses website/new-release fallback.
const { signedSearchRequest, parseSearchInteger, requestJson } = require('./app-source');
const { coverCandidates } = require('./cover-url.mjs');
const { seasonMetadata } = require('./season-groups');
const { getPlaybackDevice } = require('./playback-device');

const SEARCH_TAB = 11;
const DEFAULT_TIMEOUT_MS = 8000;

function appError(message, code) {
  return Object.assign(new Error(message), { code });
}

function cleanTitle(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

function appPosters(video) {
  const first = appCover(video.cover);
  const second = appCover(video.series_cover);
  return { cover: first || second, ...(first && second && first !== second ? { alternateCover: second } : {}) };
}

function appCover(value) {
  return coverCandidates(value)[0] || '';
}

async function defaultRequest(signed, deadline) {
  const remaining = Math.max(1, deadline - Date.now());
  try {
    return await requestJson(signed.url, { method: 'GET', headers: signed.headers, preserveEpisodeIds: true }, deadline, AbortSignal.timeout(remaining));
  } catch (error) {
    const code = error.code === 'ETIMEDOUT' || error.name === 'AbortError' || error.name === 'TimeoutError' ? 'APP_TIMEOUT'
      : /未返回有效数据|空响应/i.test(error.message) ? 'APP_EMPTY'
      : error.code || 'APP_NETWORK';
    throw appError(code === 'APP_TIMEOUT' ? 'App 搜索超时' : 'App 搜索暂不可用', code);
  }
}

function parseSearchPayload(payload, { page = 1 } = {}) {
  page = parseSearchInteger(page);
  if (page === null || page < 1 || page > 50) throw appError('App 搜索页码需为 1 至 50 的整数', 'APP_INPUT');
  if (!payload || typeof payload !== 'object') throw appError('App 搜索返回空响应', 'APP_EMPTY');
  if (Number(payload.code ?? 0) !== 0) throw appError('App 搜索返回业务错误', 'APP_BUSINESS');
  const tabs = Array.isArray(payload.search_tabs) ? payload.search_tabs : payload.data?.search_tabs;
  if (!Array.isArray(tabs)) throw appError('App 搜索数据结构异常', 'APP_SCHEMA');
  const tab = tabs.find(item => Number(item?.tab_type) === SEARCH_TAB);
  if (!tab) throw appError('App 搜索暂未返回短剧结果', 'APP_TAB_MISSING');
  const seen = new Set(), results = [];
  for (const cell of Array.isArray(tab.data) ? tab.data : []) {
    const video = (Array.isArray(cell?.video_data) ? cell.video_data : [])
      .find(item => /^\d{1,30}$/.test(String(item?.series_id || '')) &&
        Number(item.content_type) !== 1003 && item.video_category_type !== 'pugc_push_video');
    // Collection cards and commentary clips carry series IDs too, but have no drama directory.
    if (!video) continue;
    const seriesId = String(video.series_id);
    const title = cleanTitle(cell?.search_high_light?.title?.text || video.title || cell?.cell_name || '');
    if (!title || seen.has(seriesId)) continue;
    seen.add(seriesId);
    results.push({
      series_id: seriesId,
      series_title: title,
      ...appPosters(video),
      episode_count: Number(video?.episode_cnt ?? video?.episode_count ?? 0) || 0,
      description: cleanTitle(video?.series_intro || video?.video_desc || cell?.series_intro || ''),
      ...seasonMetadata(video),
      source: 'hongguo',
      url: `https://hongguoduanju.com/detail?series_id=${seriesId}`,
    });
  }
  const hasMore = tab.has_more === true && page < 50;
  return {
    success: true,
    results,
    page,
    total: 0,
    totalPages: 0,
    hasMore,
    nextPage: hasMore ? page + 1 : null,
    channel: 'app',
    cursor: {
      search_id: String(tab.search_id || ''),
      passback: String(tab.passback || ''),
      next_offset: parseSearchInteger(tab.next_offset),
    },
  };
}

async function searchApp(keyword, { page = 1, cursor = null, deadline = 0, request = defaultRequest } = {}) {
  const kw = cleanTitle(keyword);
  if (!kw || kw.length > 80) throw appError('App 搜索词无效', 'APP_INPUT');
  const pg = parseSearchInteger(page);
  if (pg === null || pg < 1 || pg > 50) throw appError('App 搜索页码需为 1 至 50 的整数', 'APP_INPUT');
  if (pg > 1 && !cursor?.search_id && !cursor?.passback && parseSearchInteger(cursor?.next_offset) === null) {
    throw appError('App 搜索游标已失效，请重新搜索', 'APP_CURSOR');
  }
  const budget = Number(deadline) > 0 ? deadline : Date.now() + DEFAULT_TIMEOUT_MS;
  if (budget <= Date.now()) throw appError('App 搜索超时', 'APP_TIMEOUT');
  const identity = await getPlaybackDevice(requestJson);
  if (budget <= Date.now()) throw appError('App 搜索超时', 'APP_TIMEOUT');
  const signed = signedSearchRequest({ keyword: kw, page: pg, cursor, identity });
  const payload = await request(signed, budget);
  return parseSearchPayload(payload, { page: pg });
}

module.exports = { searchApp, parseSearchPayload, cleanTitle, appCover, appPosters, DEFAULT_TIMEOUT_MS };
